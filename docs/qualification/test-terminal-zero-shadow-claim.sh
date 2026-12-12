#!/bin/sh
# Pass the installed PostgreSQL bin directory on PATH. No ambient DB is allowed.
set -eu
scratch=$(mktemp -d)
trap 'pg_ctl -D "$scratch/data" -m immediate -w stop > /dev/null 2>&1 || :; rm -rf "$scratch"' EXIT
port=$(node -e "const s=require('node:net').createServer();s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()});")
export PGHOST=127.0.0.1 PGPORT="$port" PGUSER=v13_test PGDATABASE=postgres
unset PGSERVICE PGSERVICEFILE PGOPTIONS PGHOSTADDR PGPASSWORD
initdb -D "$scratch/data" -U "$PGUSER" --auth=trust --no-locale --encoding=UTF8 --no-sync --set=shared_buffers=16MB >/dev/null
printf "\nunix_socket_directories = ''\n" >> "$scratch/data/postgresql.conf"
pg_ctl -D "$scratch/data" -o "-h 127.0.0.1 -p $port" -l "$scratch/pg.log" -w start >/dev/null
q() { psql -X -qAt -v ON_ERROR_STOP=1 "$@"; }
q -f "$1"
f=scratch_terminal_zero.try_shadow_claim
p1=10000000-0000-4000-8000-000000000001
p2=10000000-0000-4000-8000-000000000002
p3=10000000-0000-4000-8000-000000000003
p4=10000000-0000-4000-8000-000000000004
q <<SQL
INSERT INTO scratch_terminal_zero.approved_scope(account_id,market,policy_hash,release_sha,expires_at)
VALUES ('synthetic','mkt','policy-v','release-v',now()+interval '30 seconds');
INSERT INTO scratch_terminal_zero.verified_projection
SELECT p::uuid,'synthetic','mkt',policy,'release-v',1,
 '20000000-0000-4000-8000-000000000001'::uuid,
 '30000000-0000-4000-8000-000000000001'::uuid,
 crossing_value::uuid,'synthetic-digest',now()-interval '100 ms',
 now()-interval '100 ms'-stale,now()-interval '20 ms',now()+interval '30 seconds'
FROM (VALUES
 ('$p1','40000000-0000-4000-8000-000000000001','policy-v',interval '0 seconds'),
 ('$p2','40000000-0000-4000-8000-000000000002','policy-v',interval '0 seconds'),
 ('$p3','40000000-0000-4000-8000-000000000003','policy-v',interval '10 seconds'),
 ('$p4','40000000-0000-4000-8000-000000000004','other-policy',interval '0 seconds')
) as items(p,crossing_value,policy,stale);
SQL
[ "$(q -c "SELECT $f('$p1')")" = f ] # disabled
q -c "UPDATE scratch_terminal_zero.approved_scope SET enabled=true"
[ "$(q -c "SELECT $f('$p3')")" = f ] # stale
[ "$(q -c "SELECT $f('$p4')")" = f ] # wrong policy
q -c "SELECT $f('$p1')" > "$scratch/first" & first=$!
q -c "SELECT $f('$p2')" > "$scratch/second" & second=$!
wait "$first"; wait "$second"
[ "$(cat "$scratch/first" "$scratch/second" | sort | tr -d '\n')" = ft ]
[ "$(q -c "SELECT count(*) FROM scratch_terminal_zero.shadow_claim")" = 1 ]
# New connection to same durable ledger: no extra admission after worker restart/replay.
[ "$(q -c "SELECT $f('$p1'),$f('$p2')")" = 'f|f' ]
printf '%s\n' 'SHADOW_CLAIM_PASS disabled stale wrong-policy concurrent-once new-session-no-replay; no transport'
