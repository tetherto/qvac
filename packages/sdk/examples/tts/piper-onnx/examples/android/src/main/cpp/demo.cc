// Thin Android host for the public Bare Kit C API. Model code lives in the JS
// worker.
#include <bare-kit.h>
#include <condition_variable>
#include <jni.h>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

struct Worklet {
  bare_worklet_t *runtime = nullptr;
  std::mutex mutex;
  std::condition_variable changed;
  int code = 0;
  bool exited = false;
  ~Worklet() {
    if (runtime)
      bare_worklet_abandon(runtime);
  }
};

static void on_exit(int code, void *data) {
  auto *w = static_cast<Worklet *>(data);
  std::lock_guard<std::mutex> lock(w->mutex);
  w->code = code;
  w->exited = true;
  w->changed.notify_one();
}

extern "C" JNIEXPORT jlong JNICALL
Java_org_qvac_example_piper_SpeechActivity_openWorker(JNIEnv *env,
                                                      jobject activity,
                                                      jobjectArray args) {
  auto w = std::make_unique<Worklet>();
  JavaVM *vm;
  env->GetJavaVM(&vm);
  bare_worklet_options_t options{};
  options.platform.android.jvm = vm;
  options.platform.android.context = activity;
  if (bare_worklet_create(&options, &w->runtime) < 0 ||
      bare_worklet_on_exit(w->runtime, on_exit, w.get()) < 0)
    return 0;
  std::vector<std::string> strings;
  for (jsize i = 0; i < env->GetArrayLength(args); ++i) {
    auto arg = static_cast<jstring>(env->GetObjectArrayElement(args, i));
    const char *str = env->GetStringUTFChars(arg, nullptr);
    if (!str)
      return 0;
    strings.emplace_back(str);
    env->ReleaseStringUTFChars(arg, str);
    env->DeleteLocalRef(arg);
  }
  std::vector<const char *> argv;
  for (const auto &s : strings)
    argv.push_back(s.c_str());
  if (bare_worklet_start(w->runtime, "speak.bundle", nullptr, 0,
                         static_cast<int>(argv.size()), argv.data()) < 0)
    return 0;
  return reinterpret_cast<jlong>(w.release());
}

extern "C" JNIEXPORT jint JNICALL
Java_org_qvac_example_piper_SpeechActivity_waitForWorker(JNIEnv *, jobject,
                                                         jlong address) {
  auto *w = reinterpret_cast<Worklet *>(address);
  std::unique_lock<std::mutex> lock(w->mutex);
  w->changed.wait(lock, [w] { return w->exited; });
  return w->code;
}

extern "C" JNIEXPORT void JNICALL
Java_org_qvac_example_piper_SpeechActivity_stopWorker(JNIEnv *, jobject,
                                                      jlong address) {
  bare_worklet_terminate(reinterpret_cast<Worklet *>(address)->runtime);
}

extern "C" JNIEXPORT void JNICALL
Java_org_qvac_example_piper_SpeechActivity_closeWorker(JNIEnv *, jobject,
                                                       jlong address) {
  delete reinterpret_cast<Worklet *>(address);
}
