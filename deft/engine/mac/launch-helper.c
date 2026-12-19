// CU lead, 16 Dec 2026. Restore the signed app's own permission identity.
// This launcher accepts no target or arguments from the caller.
#include <CommonCrypto/CommonDigest.h>
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>
#ifndef HELPER_PATH
#error HELPER_PATH is required
#endif
#ifndef HELPER_SHA256
#error HELPER_SHA256 is required
#endif
extern char **environ;
static int failed(const char *s) { fprintf(stderr,"%s\n",s);return 70; }
int main(int argc, char **argv) {
  (void)argv;
  if (argc != 1) return failed("unexpected launcher argument");
  char resolved[4096];
  if (!realpath(HELPER_PATH,resolved) || strcmp(resolved,HELPER_PATH)) return failed("helper path changed");
  int fd=open(HELPER_PATH,O_RDONLY|O_NOFOLLOW);
  struct stat st;
  if(fd<0 || fstat(fd,&st) || !S_ISREG(st.st_mode) || st.st_uid!=geteuid() ||
     (st.st_mode & 022) || st.st_size<1 || st.st_size>16000000) return failed("unsafe helper");
  CC_SHA256_CTX ctx;
  CC_SHA256_Init(&ctx);
  unsigned char buffer[8192], hash[CC_SHA256_DIGEST_LENGTH];
  ssize_t n;
  while((n=read(fd,buffer,sizeof(buffer)))>0)CC_SHA256_Update(&ctx,buffer,(CC_LONG)n);
  close(fd);
  if(n<0)return failed("cannot read helper");
  CC_SHA256_Final(hash,&ctx);
  char hex[65];
  for(int i=0;i<32;i++)snprintf(hex+i*2,3,"%02x",hash[i]);
  if(strcmp(hex,HELPER_SHA256))return failed("helper changed");
  typedef int (*Fn)(posix_spawnattr_t *,int);
  Fn disclaim=(Fn)dlsym(RTLD_DEFAULT,"responsibility_spawnattrs_setdisclaim");
  if(!disclaim)return failed("app launch identity unsupported");
  posix_spawnattr_t attr;
  if(posix_spawnattr_init(&attr))return failed("cannot prepare app launch");
  int err=posix_spawnattr_setflags(&attr,POSIX_SPAWN_SETEXEC);
  if(!err)err=disclaim(&attr,1);
  if(err){posix_spawnattr_destroy(&attr);return failed("cannot assign app launch identity");}
  char *args[]={HELPER_PATH,NULL};
  err=posix_spawn(NULL,HELPER_PATH,NULL,&attr,args,environ);
  posix_spawnattr_destroy(&attr);
  return failed(err?"signed app launch failed":"app did not replace launcher");
}
