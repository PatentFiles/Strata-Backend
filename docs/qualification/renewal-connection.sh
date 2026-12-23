#!/bin/sh
# macOS, existing locked Node dependencies, PostgreSQL 17 with TLS support.
set -eu
umask 077
node=$1
pg=$2
root="$PWD"
scratch=$(mktemp -d /private/tmp/rn-tls.XXXXXXXX)
profile="(version 1)(allow default)(deny network*)(allow network* (local unix-socket (subpath \"$scratch\")))(allow network* (remote unix-socket (subpath \"$scratch\")))(allow network-bind (local ip \"localhost:48836\"))(allow network-inbound (local ip \"localhost:48836\"))(allow network-outbound (remote ip \"localhost:48836\"))"
offline(){
 env -i HOME="$scratch" PATH=/usr/bin:/bin TZ=UTC LC_ALL=C NODE_PATH="$root/artifacts/api-server/node_modules" \
   NODE_ENV=test STRATA_OFFLINE_ORDERS_DISABLED=true LIVE_EXECUTION_ENABLED=false V13_PRODUCTION_EXECUTION_ENABLED=false \
   FORWARD_TEST_PRODUCTION_WORKER_ENABLED=false /usr/bin/sandbox-exec -p "$profile" "$@"
}
cleanup(){
 if test -f "$scratch/data/postmaster.pid";then offline "$pg/pg_ctl" -D "$scratch/data" -m fast -w stop >/dev/null;fi
 test ! -f "$scratch/data/postmaster.pid" && /usr/bin/python3 -B -c 'import os,sys,shutil,re;p=sys.argv[1];assert re.fullmatch(r"/private/tmp/rn-tls\.[a-zA-Z0-9]{8}",p) and os.path.realpath(p)==p;shutil.rmtree(p)' "$scratch"
}
trap cleanup EXIT
offline /usr/bin/python3 -B - <<'PY'
import socket,errno
for f,h in ((socket.AF_INET,'192.0.2.1'),(socket.AF_INET6,'2001:db8::1'),(socket.AF_INET,'127.0.0.1')):
 with socket.socket(f,socket.SOCK_STREAM) as s:
  s.settimeout(0.2)
  assert s.connect_ex((h,9))==errno.EPERM
print('IPv4 and IPv6 egress denied, unrelated loopback denied')
PY
offline "$node" - "$scratch" <<'BUILD'
require("esbuild").buildSync({entryPoints:['docs/qualification/renewal-connection.fixture.ts'],
 bundle:true,platform:'node',format:'esm',external:['pg','pg-native'],outfile:process.argv[2]+'/test.mjs'});
BUILD
ln -s "$root/artifacts/api-server/node_modules" "$scratch/node_modules"
cd "$scratch"
cat > tls.cnf <<'TLS'
[req]
distinguished_name=dn
prompt=no
x509_extensions=ext
[dn]
CN=localhost
[ext]
subjectAltName=DNS:localhost
TLS
for name in server other;do
 offline /usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -days 1 -config tls.cnf -keyout "$name.key" -out "$name.crt" 2>/dev/null
 chmod 600 "$name.key"
done
offline "$pg/initdb" -D "$scratch/data" -U fixture --auth-host=reject --auth-local=trust --no-locale --encoding=UTF8 --no-sync >init.log
printf "%s\n" "hostssl postgres strata_renewal_delivery_v1 127.0.0.1/32 scram-sha-256" "host all all 127.0.0.1/32 reject" "local postgres fixture trust" >data/pg_hba.conf
cat >>data/postgresql.conf <<PG
ssl=on
ssl_cert_file='$scratch/server.crt'
ssl_key_file='$scratch/server.key'
password_encryption='scram-sha-256'
log_min_error_statement=panic
cluster_name='synthetic_restricted_tls'
unix_socket_permissions=0700
PG
offline "$pg/pg_ctl" -D "$scratch/data" -l "$scratch/pg.log" -o "-p 48836 -h 127.0.0.1 -k $scratch" -w start >/dev/null
offline "$node" "$scratch/test.mjs" > result.log 2>&1 || {
 grep -E '^(AssertionError|[A-Za-z]*Error:|.* at .*test.mjs:|.*ERR_ASSERTION|.*expected:|.*actual:)' result.log |cut -c1-125 | head -10
 exit 1
}
grep '^{"tls":true,' result.log
