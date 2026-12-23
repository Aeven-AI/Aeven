// Recognition shared by the speech worker (worker.cpp) and the phone app's module (mobile/modules/whisper): model
// loading, decoding, and the JSON result line described in worker.cpp.
#pragma once

#include "whisper.h"

#include <chrono>
#include <cstdint>
#include <cstdio>
#include <string>
#include <vector>

namespace avn_whisper {

struct Options {
    std::string model;
    std::string vad_model;
    int threads = 4;
    bool gpu = true;
    uint32_t max_samples = 16000 * 120;
    whisper_vad_params vad = whisper_vad_default_params();
};

// JSON string escaping; the recognizer emits UTF-8, which passes through unchanged.
inline std::string json_string(const std::string & text) {
    std::string out = "\"";
    for (const unsigned char c : text) {
        switch (c) {
            case '"': out += "\\\""; break;
            case '\\': out += "\\\\"; break;
            case '\n': out += "\\n"; break;
            case '\r': out += "\\r"; break;
            case '\t': out += "\\t"; break;
            default:
                if (c < 0x20) {
                    char escaped[7];
                    std::snprintf(escaped, sizeof escaped, "\\u%04x", c);
                    out += escaped;
                } else {
                    out += static_cast<char>(c);
                }
        }
    }
    return out + "\"";
}

inline std::string error_reply(const char * code, const std::string & message) {
    return std::string("{\"error\":") + json_string(message) + ",\"code\":" + json_string(code) + "}";
}

inline std::string trim(const std::string & text) {
    const size_t first = text.find_first_not_of(" \t\r\n");
    if (first == std::string::npos) return "";
    return text.substr(first, text.find_last_not_of(" \t\r\n") - first + 1);
}

// Greedy decoding starting at temperature 0, with no conditioning on earlier text. A segment whose output
// fails whisper.cpp's entropy or log-probability thresholds is decoded again at a higher temperature: that
// fallback is what breaks Whisper's repetition loops ("yn ymgyrch yn ymgyrch ..."), and it costs nothing on
// audio that decodes cleanly the first time.
inline whisper_full_params decoding_params(const Options & options) {
    whisper_full_params params = whisper_full_default_params(WHISPER_SAMPLING_GREEDY);
    params.n_threads = options.threads;
    params.temperature = 0.0f;
    params.temperature_inc = 0.2f;
    params.no_context = true;
    params.no_timestamps = false;
    params.print_progress = false;
    params.print_realtime = false;
    params.print_special = false;
    params.print_timestamps = false;
    params.suppress_nst = true;
    return params;
}

// Load the model, check the VAD model, and warm up; nullptr, with the cause on stderr, when any of it fails.
inline whisper_context * load(const Options & options) {
    whisper_context_params context_params = whisper_context_default_params();
    context_params.use_gpu = options.gpu;
    whisper_context * context = whisper_init_from_file_with_params(options.model.c_str(), context_params);
    if (context == nullptr) {
        std::fprintf(stderr, "avn-whisper-worker: failed to load model %s\n", options.model.c_str());
        return nullptr;
    }
    whisper_vad_context * vad = whisper_vad_init_from_file_with_params(options.vad_model.c_str(), whisper_vad_default_context_params());
    if (vad == nullptr) {
        std::fprintf(stderr, "avn-whisper-worker: failed to load VAD model %s\n", options.vad_model.c_str());
        whisper_free(context);
        return nullptr;
    }
    whisper_vad_free(vad);
    // One second of silence decoded without VAD allocates compute buffers, so the first recording is not slower.
    const std::vector<float> warmup(16000, 0.0f);
    whisper_full_params warmup_params = decoding_params(options);
    warmup_params.language = "en";
    if (whisper_full(context, warmup_params, warmup.data(), static_cast<int>(warmup.size())) != 0) {
        std::fprintf(stderr, "avn-whisper-worker: warm-up inference failed\n");
        whisper_free(context);
        return nullptr;
    }
    return context;
}

// Transcribe 16 kHz mono samples in a supported language or "auto". `abort` returning true ends it with an error reply.
inline std::string transcribe(whisper_context * context, const Options & options, const std::string & language,
    const std::vector<float> & samples, ggml_abort_callback abort = nullptr, void * abort_data = nullptr) {
    whisper_full_params params = decoding_params(options);
    params.language = language.c_str();
    params.abort_callback = abort;
    params.abort_callback_user_data = abort_data;
    params.vad = true;
    params.vad_model_path = options.vad_model.c_str();
    params.vad_params = options.vad;

    const auto started = std::chrono::steady_clock::now();
    if (whisper_full(context, params, samples.data(), static_cast<int>(samples.size())) != 0) {
        return error_reply("inference", "Whisper inference failed");
    }
    std::string text;
    std::string timed = "[";
    const int segments = whisper_full_n_segments(context);
    for (int i = 0; i < segments; i++) {
        const std::string segment = whisper_full_get_segment_text(context, i);
        text += segment;
        char times[96];
        // whisper.cpp reports segment bounds in centiseconds of the submitted recording.
        std::snprintf(times, sizeof times, "%s{\"start\":%.2f,\"end\":%.2f,\"text\":", i == 0 ? "" : ",",
            static_cast<double>(whisper_full_get_segment_t0(context, i)) / 100.0,
            static_cast<double>(whisper_full_get_segment_t1(context, i)) / 100.0);
        timed += times + json_string(trim(segment)) + "}";
    }
    timed += "]";
    const double seconds = std::chrono::duration<double>(std::chrono::steady_clock::now() - started).count();
    char metrics[64];
    std::snprintf(metrics, sizeof metrics, ",\"inferenceSeconds\":%.6f", seconds);
    const char * decoded = whisper_lang_str(whisper_full_lang_id(context));
    return "{\"text\":" + json_string(trim(text)) + metrics + ",\"language\":" + json_string(decoded == nullptr ? "" : decoded)
        + ",\"segments\":" + timed + "}";
}

} // namespace avn_whisper
