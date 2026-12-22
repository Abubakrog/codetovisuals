/* Linked into traced C/C++ programs: redirects stdio to files and logs heap blocks for the debugger. */
#include <stdio.h>
#include <stdlib.h>
#ifdef _WIN32
#include <io.h>
#define dup2 _dup2
#define fileno _fileno
#else
#include <unistd.h>
#endif

#define CAP 65536
struct { void *p; long n; } ctv_log[CAP];
volatile long ctv_count = 0;
static void note(void *p, long n) {
  if (p && ctv_count < CAP) { ctv_log[ctv_count].p = p; ctv_log[ctv_count].n = n; ctv_count++; }
}
void *__real_malloc(size_t); void *__real_calloc(size_t, size_t);
void *__real_realloc(void *, size_t); void __real_free(void *);
void *__wrap_malloc(size_t n) { void *p = __real_malloc(n); note(p, (long)n); return p; }
void *__wrap_calloc(size_t a, size_t b) { void *p = __real_calloc(a, b); note(p, (long)(a * b)); return p; }
void *__wrap_realloc(void *q, size_t n) { void *p = __real_realloc(q, n); if (p) { note(q, -1); note(p, (long)n); } return p; }
void __wrap_free(void *p) { note(p, -1); __real_free(p); }

__attribute__((constructor)) static void ctv_init(void) {
  freopen("stdin.txt", "r", stdin);
  freopen("stdout.txt", "w", stdout);
  setvbuf(stdout, NULL, _IONBF, 0);
  dup2(fileno(stdout), fileno(stderr));
  setvbuf(stderr, NULL, _IONBF, 0);
}
