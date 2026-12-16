// Harmless backend candidate: records only whether the OS loaded this library.
#include <stdio.h>
#include <stdlib.h>

static void record_load(void) {
  const char *path = getenv("QVAC_TEST_BACKEND_MARKER");
  if (path == NULL)
    return;
  FILE *marker = fopen(path, "wb");
  if (marker == NULL)
    return;
  fputs("loaded", marker);
  fclose(marker);
}

#ifdef _WIN32
#include <windows.h>
__declspec(dllexport) int ggml_backend_score(void) { return 0; }
BOOL WINAPI DllMain(HINSTANCE instance, DWORD reason, LPVOID reserved) {
  (void)instance;
  (void)reserved;
  if (reason == DLL_PROCESS_ATTACH)
    record_load();
  return TRUE;
}
#else
int ggml_backend_score(void) { return 0; }
__attribute__((constructor)) static void on_load(void) { record_load(); }
#endif
