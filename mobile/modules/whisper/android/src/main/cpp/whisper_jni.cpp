// The calls of WhisperModule.kt. One thread makes them all, except `cancel`.
#include "recognizer.hpp"
#include "ggml-backend.h"

#include <android/log.h>
#include <atomic>
#include <dlfcn.h>
#include <jni.h>

namespace {

avn_whisper::Options options;
whisper_context * context = nullptr;
std::atomic<bool> cancelled{false};

std::string string_of(JNIEnv * env, jstring value) {
    const char * chars = env->GetStringUTFChars(value, nullptr);
    std::string out(chars);
    env->ReleaseStringUTFChars(value, chars);
    return out;
}

// ggml looks for these files in a folder, but Android keeps an app's libraries inside its package.
bool load_backend() {
    static bool loaded = false;
    if (loaded) return true;
    std::string best;
    int best_score = 0;
    for (const char * variant : {"armv8.0_1", "armv8.2_1", "armv8.2_2", "armv8.6_1", "armv9.0_1", "armv9.2_1", "armv9.2_2"}) {
        const std::string name = std::string("libggml-cpu-android_") + variant + ".so";
        void * library = dlopen(name.c_str(), RTLD_NOW | RTLD_LOCAL);
        if (library == nullptr) continue;
        const auto score = reinterpret_cast<int (*)()>(dlsym(library, "ggml_backend_score"));
        const int value = score == nullptr ? 0 : score();
        if (value > best_score) { best_score = value; best = name; }
        dlclose(library);
    }
    __android_log_print(ANDROID_LOG_INFO, "AevenWhisper", "processor library: %s", best.c_str());
    loaded = !best.empty() && ggml_backend_load(best.c_str()) != nullptr;
    return loaded;
}

} // namespace

extern "C" JNIEXPORT jboolean JNICALL
Java_io_aeven_whisper_WhisperModule_open(JNIEnv * env, jobject, jstring model, jstring vad, jint threads) {
    if (context != nullptr) return JNI_TRUE;
    whisper_log_set([](enum ggml_log_level level, const char * text, void *) {
        if (level >= GGML_LOG_LEVEL_WARN) __android_log_write(ANDROID_LOG_WARN, "AevenWhisper", text);
    }, nullptr);
    if (!load_backend()) return JNI_FALSE;
    options.model = string_of(env, model);
    options.vad_model = string_of(env, vad);
    options.threads = threads;
    context = avn_whisper::load(options);
    return context != nullptr;
}

extern "C" JNIEXPORT void JNICALL
Java_io_aeven_whisper_WhisperModule_shut(JNIEnv *, jobject) {
    if (context != nullptr) whisper_free(context);
    context = nullptr;
}

extern "C" JNIEXPORT void JNICALL
Java_io_aeven_whisper_WhisperModule_stop(JNIEnv *, jobject) { cancelled = true; }

// The result is UTF-8, which JNI's own strings are not for every character.
extern "C" JNIEXPORT jbyteArray JNICALL
Java_io_aeven_whisper_WhisperModule_recognize(JNIEnv * env, jobject, jstring language, jshortArray sound, jint from) {
    cancelled = false;
    std::vector<float> samples(env->GetArrayLength(sound) - from);
    jshort * values = env->GetShortArrayElements(sound, nullptr);
    for (size_t i = 0; i < samples.size(); i++) samples[i] = static_cast<float>(values[from + i]) / 32768.0f;
    env->ReleaseShortArrayElements(sound, values, JNI_ABORT);
    const std::string reply = context == nullptr ? avn_whisper::error_reply("inference", "The speech model is not loaded")
        : avn_whisper::transcribe(context, options, string_of(env, language), samples, [](void *) { return cancelled.load(); });
    jbyteArray out = env->NewByteArray(static_cast<jsize>(reply.size()));
    env->SetByteArrayRegion(out, 0, static_cast<jsize>(reply.size()), reinterpret_cast<const jbyte *>(reply.data()));
    return out;
}
