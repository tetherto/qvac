#include <stddef.h>

#ifdef _WIN32
#include <windows.h>
#else
#include <dlfcn.h>
#endif

int main(int argc, char **argv) {
  if (argc != 2)
    return 2;
#ifdef _WIN32
  HMODULE library = LoadLibraryA(argv[1]);
  if (library == NULL)
    return 1;
  FreeLibrary(library);
#else
  void *library = dlopen(argv[1], RTLD_NOW);
  if (library == NULL)
    return 1;
  dlclose(library);
#endif
  return 0;
}
