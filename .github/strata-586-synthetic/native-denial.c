/* Linux-only fixture admission probe. Run only inside Docker network=none,
 * after guard.mjs has verified the loopback-only network namespace. */
#define _POSIX_C_SOURCE 200809L
#include <arpa/inet.h>
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/socket.h>
#include <sys/wait.h>
#include <unistd.h>
static void check(int ok) {
  if (!ok) { fputs("native network denial unverified\n",stderr); exit(1); }
}
static void deny(int family,const char *literal) {
  int fd=socket(family,SOCK_STREAM,0);
  check(fd>=0);
  struct sockaddr_in a={.sin_family=AF_INET,.sin_port=htons(9)};
  struct sockaddr_in6 b={.sin6_family=AF_INET6,.sin6_port=htons(9)};
  int ipv4=family==AF_INET;
  check(inet_pton(family,literal,ipv4?(void *)&a.sin_addr:(void *)&b.sin6_addr)==1);
  int result=connect(fd,ipv4?(struct sockaddr *)&a:(struct sockaddr *)&b,
                     ipv4?(socklen_t)sizeof a:(socklen_t)sizeof b);
  int failure=errno;
  check(close(fd)==0);
  check(result==-1 && (failure==EPERM || failure==EACCES || failure==ENETUNREACH));
  printf("native_ipv%d_denied errno=%d\n",ipv4?4:6,failure);
}
static void probe(void) {
  alarm(4);
  check(getuid()!=0 && geteuid()!=0 && getenv("LD_PRELOAD")==NULL);
  int fd=socket(AF_INET,SOCK_STREAM,0);
  check(fd>=0);
  struct sockaddr_in loop={.sin_family=AF_INET};
  check(inet_pton(AF_INET,"127.0.0.1",&loop.sin_addr)==1);
  socklen_t len=sizeof loop;
  check(bind(fd,(struct sockaddr *)&loop,len)==0 && listen(fd,1)==0);
  check(getsockname(fd,(struct sockaddr *)&loop,&len)==0);
  int client=socket(AF_INET,SOCK_STREAM,0);
  check(client>=0 && connect(client,(struct sockaddr *)&loop,len)==0);
  int accepted=accept(fd,NULL,NULL);
  check(accepted>=0 && close(accepted)==0 && close(client)==0 && close(fd)==0);
  deny(AF_INET,"192.0.2.1");
  deny(AF_INET6,"2001:db8::1");
  alarm(0);
}
int main(void) {
  setbuf(stdout,NULL);
  probe();
  pid_t pid=fork();
  check(pid>=0);
  if (pid==0) { probe(); _exit(0); }
  int status=0;
  check(waitpid(pid,&status,0)==pid && WIFEXITED(status) && WEXITSTATUS(status)==0);
  puts("NATIVE_LOOPBACK_OK_DENY_V4_V6_PARENT_AND_CHILD");
  return 0;
}
