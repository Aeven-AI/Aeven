# Whisper for the phone: the pinned whisper.cpp source and the recognition code of the desktop's worker.
cmake_minimum_required(VERSION 3.22)
project(aeven_whisper C CXX)

get_filename_component(NATIVE "${CMAKE_CURRENT_SOURCE_DIR}/../../../../../../../native/whisper-cpp" ABSOLUTE)
file(READ "${NATIVE}/source.json" SOURCE_LOCK)
string(JSON VERSION GET "${SOURCE_LOCK}" version)
set(WHISPER_SOURCE_DIR "${NATIVE}/.cache/whisper.cpp-${VERSION}")
if(NOT EXISTS "${WHISPER_SOURCE_DIR}/include/whisper.h")
  message(FATAL_ERROR "whisper.cpp ${VERSION} is missing; fetch it with `pnpm --dir native/whisper-cpp run build:native`")
endif()

# One library for each generation of ARM processors, of which the module loads the fastest the phone can run.
set(BUILD_SHARED_LIBS ON)
set(GGML_NATIVE OFF)
set(GGML_BACKEND_DL ON)
set(GGML_CPU_ALL_VARIANTS ON)
set(GGML_OPENMP OFF)
set(WHISPER_BUILD_TESTS OFF)
set(WHISPER_BUILD_EXAMPLES OFF)
set(WHISPER_BUILD_SERVER OFF)
add_subdirectory("${WHISPER_SOURCE_DIR}" whisper)

add_library(aeven-whisper SHARED whisper_jni.cpp)
target_compile_features(aeven-whisper PRIVATE cxx_std_17)
target_include_directories(aeven-whisper PRIVATE "${NATIVE}/src")
target_link_libraries(aeven-whisper PRIVATE whisper dl log)
