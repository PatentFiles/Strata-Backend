/* Same unprivileged uid, umask and /tmp location as the disposable reader.
 * Never open an external socket or retry a denial. No arguments or payload. */
#define _POSIX_C_SOURCE 200809L
#include <errno.h>
#include <fcntl.h>
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <unistd.h>

static const char *category(int err) {
  switch (err) {
    case EPERM: return "eperm";
    case EACCES: return "eacces";
    case EROFS: return "readonly";
    case EADDRINUSE: return "inuse";
    case EAFNOSUPPORT: return "unsupported";
    case 0: return "scope";
    default: return "other";
  }
}

int main(void) {
  char dir[]="/tmp/reader-int-XXXXXX";
  struct sockaddr_un addr={.sun_family=AF_UNIX};
  struct stat st;
  int made=0, bound=0, file=0, fd=-1, client=-1, peer=-1;
  int err=0;
  const char *stage=NULL;
  alarm(5);
#define REQUIRE(x,s) do { if (!(x)) {stage=(s); goto finish;} } while(0)
#define CHECK(x,s) do { if ((x)<0) {err=errno;stage=(s); goto finish;} } while(0)
  REQUIRE(getuid()!=0 && getuid()==geteuid() && !getenv("LD_PRELOAD"), "identity");
  if (!mkdtemp(dir)) {err=errno;stage="directory";goto finish;}
  made=1;
  CHECK(lstat(dir,&st),"directory");
  REQUIRE(S_ISDIR(st.st_mode) && st.st_uid==geteuid() && (st.st_mode&07777)==0700,"directory");
  int n=snprintf(addr.sun_path,sizeof addr.sun_path,"%s/reader.sock",dir);
  REQUIRE(n>0 && (size_t)n<sizeof addr.sun_path,"directory");
  /* Prove ordinary private file creation works before classifying bind. */
  CHECK(fd=open(addr.sun_path,O_RDWR|O_CREAT|O_EXCL|O_NOFOLLOW,0600),"file");
  file=1;
  CHECK(fstat(fd,&st),"file");
  REQUIRE(S_ISREG(st.st_mode) && st.st_nlink==1 && st.st_uid==geteuid() &&
          (st.st_mode&07777)==0600,"file");
  CHECK(close(fd),"file"); fd=-1;
  CHECK(unlink(addr.sun_path),"file"); file=0;
  CHECK(fd=socket(AF_UNIX,SOCK_STREAM,0),"socket");
  socklen_t len=(socklen_t)(offsetof(struct sockaddr_un,sun_path)+(size_t)n+1);
  CHECK(bind(fd,(struct sockaddr *)&addr,len),"bind"); bound=1;
  CHECK(listen(fd,1),"listen");
  CHECK(chmod(addr.sun_path,0600),"mode");
  CHECK(lstat(addr.sun_path,&st),"mode");
  REQUIRE(S_ISSOCK(st.st_mode) && st.st_uid==geteuid() && (st.st_mode&07777)==0600,"mode");
  CHECK(client=socket(AF_UNIX,SOCK_STREAM,0),"socket");
  CHECK(connect(client,(struct sockaddr *)&addr,len),"connect");
  CHECK(peer=accept(fd,NULL,NULL),"accept");
finish:
  if(peer>=0) close(peer);
  if(client>=0) close(client);
  if(fd>=0) close(fd);
  int cleanup=(file||bound) && unlink(addr.sun_path)!=0;
  if(made && rmdir(dir)!=0) cleanup=1;
  if(cleanup && !stage){stage="cleanup";err=errno;}
  if(stage){printf("STRATA_UNIX native %s %s\n",stage,category(err));return 1;}
  puts("STRATA_UNIX native pass ok");
  return 0;
}
