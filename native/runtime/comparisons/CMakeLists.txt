if(NOT MSVC OR NOT CMAKE_SIZEOF_VOID_P EQUAL 8 OR CMAKE_GENERATOR_PLATFORM MATCHES "ARM")
  message(FATAL_ERROR "The CEF comparison host requires the Windows x64 MSVC toolchain")
endif()
include(FetchContent)
set(EXO_CEF_ROOT "" CACHE PATH "Extracted pinned CEF minimal distribution for offline builds")
file(READ "${CMAKE_CURRENT_SOURCE_DIR}/../dependencies.lock.json" EXO_RUNTIME_DEPENDENCIES)
string(JSON EXO_CEF_URL GET "${EXO_RUNTIME_DEPENDENCIES}" cefComparison url)
string(JSON EXO_CEF_SHA256 GET "${EXO_RUNTIME_DEPENDENCIES}" cefComparison sha256)
string(JSON EXO_CEF_VERSION GET "${EXO_RUNTIME_DEPENDENCIES}" cefComparison version)
if(NOT EXO_CEF_ROOT)
  FetchContent_Declare(exo_cef URL "${EXO_CEF_URL}" URL_HASH "SHA256=${EXO_CEF_SHA256}"
    TLS_VERIFY TRUE DOWNLOAD_EXTRACT_TIMESTAMP TRUE)
  # CEF's top-level CMake builds its demos; only populate the archive here.
  FetchContent_GetProperties(exo_cef)
  if(NOT exo_cef_POPULATED)
    FetchContent_Populate(exo_cef)
  endif()
  set(EXO_CEF_ROOT "${exo_cef_SOURCE_DIR}")
endif()
if(NOT EXISTS "${EXO_CEF_ROOT}/Release/bootstrap.exe")
  message(FATAL_ERROR "The pinned CEF distribution must include the official sandbox bootstrap.exe")
endif()
file(STRINGS "${EXO_CEF_ROOT}/include/cef_version.h" EXO_CEF_VERSION_LINE REGEX "^#define CEF_VERSION \"")
if(NOT EXO_CEF_VERSION_LINE STREQUAL "#define CEF_VERSION \"${EXO_CEF_VERSION}\"")
  message(FATAL_ERROR "The CEF distribution does not match dependencies.lock.json")
endif()

set(CEF_ROOT "${EXO_CEF_ROOT}")
set(USE_SANDBOX ON)
set(USE_ATL OFF)
list(APPEND CMAKE_MODULE_PATH "${CEF_ROOT}/cmake")
find_package(CEF REQUIRED)
add_subdirectory("${CEF_LIBCEF_DLL_WRAPPER_PATH}" "${CMAKE_CURRENT_BINARY_DIR}/libcef_dll_wrapper")

add_library(exo-cef SHARED cef_host.cpp)
target_include_directories(exo-cef SYSTEM PRIVATE "${CEF_ROOT}")
target_include_directories(exo-cef PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/../windows")
target_link_libraries(exo-cef PRIVATE exo_runtime_core libcef_dll_wrapper
  "${CEF_ROOT}/Release/libcef.lib" ${CEF_STANDARD_LIBS} user32 ole32 shell32 uuid)
target_compile_features(exo-cef PRIVATE cxx_std_20)
target_compile_definitions(exo-cef PRIVATE CEF_USE_BOOTSTRAP CEF_API_VERSION=CEF_API_VERSION_LAST
  UNICODE _UNICODE WIN32_LEAN_AND_MEAN NOMINMAX WINVER=0x0A00 _WIN32_WINNT=0x0A00)
target_compile_options(exo-cef PRIVATE /W4 /WX /permissive- /utf-8 /EHsc)
target_link_options(exo-cef PRIVATE /DYNAMICBASE /NXCOMPAT)
set_target_properties(exo-cef PROPERTIES PREFIX "" RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/cef-comparison"
  MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")

# Keep the entire official Release and Resources payload. No browser files are
# removed to make a smaller package; this is a comparative build only.
add_custom_command(TARGET exo-cef POST_BUILD
  COMMAND "${CMAKE_COMMAND}" -E copy_directory "${CEF_ROOT}/Release" "$<TARGET_FILE_DIR:exo-cef>"
  COMMAND "${CMAKE_COMMAND}" -E copy_directory "${CEF_ROOT}/Resources" "$<TARGET_FILE_DIR:exo-cef>"
  COMMAND "${CMAKE_COMMAND}" -E copy_if_different "${CEF_ROOT}/Release/bootstrap.exe" "$<TARGET_FILE_DIR:exo-cef>/exo-cef.exe"
  COMMAND "${CMAKE_COMMAND}" -E copy_if_different "${CEF_ROOT}/LICENSE.txt" "$<TARGET_FILE_DIR:exo-cef>/CEF-LICENSE.txt"
  COMMAND "${CMAKE_COMMAND}" -E copy_if_different "${CEF_ROOT}/CREDITS.html" "$<TARGET_FILE_DIR:exo-cef>/CREDITS.html"
  COMMAND "${CMAKE_COMMAND}" -E copy_if_different "${CMAKE_CURRENT_SOURCE_DIR}/../notices/nlohmann-json-LICENSE.txt" "$<TARGET_FILE_DIR:exo-cef>/nlohmann-json-LICENSE.txt"
  COMMAND "${CMAKE_COMMAND}" -E copy_if_different "${CMAKE_CURRENT_SOURCE_DIR}/../../../LICENSE" "$<TARGET_FILE_DIR:exo-cef>/ExoJS-LICENSE.txt"
  VERBATIM)
