include(FetchContent)

# The SDK is a build dependency; it does not contain the player-facing browser.
# This stable SDK predates the checked-in host and is pinned independently from
# each portable application's Fixed Version runtime receipt.
set(EXO_WEBVIEW2_SDK_VERSION "1.0.4370.26")
set(EXO_WEBVIEW2_SDK_SHA256 "1c0dacac84b70109b3fd42f90c53a0ba942abc3a87590d7a4e0ccd86e4a06cf4")
set(EXO_WEBVIEW2_SDK_ROOT "" CACHE PATH "Extracted pinned WebView2 SDK for offline contributor builds")

if(NOT EXO_WEBVIEW2_SDK_ROOT)
  FetchContent_Declare(exo_webview2_sdk
    URL "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/${EXO_WEBVIEW2_SDK_VERSION}/microsoft.web.webview2.${EXO_WEBVIEW2_SDK_VERSION}.nupkg"
    DOWNLOAD_NAME "webview2-sdk.zip"
    URL_HASH "SHA256=${EXO_WEBVIEW2_SDK_SHA256}"
    TLS_VERIFY TRUE
    DOWNLOAD_EXTRACT_TIMESTAMP TRUE)
  FetchContent_MakeAvailable(exo_webview2_sdk)
  set(EXO_WEBVIEW2_SDK_ROOT "${exo_webview2_sdk_SOURCE_DIR}")
endif()

if(NOT CMAKE_SIZEOF_VOID_P EQUAL 8 OR CMAKE_GENERATOR_PLATFORM MATCHES "ARM")
  message(FATAL_ERROR "The first qualified build target is Windows x64; ARM64 and x86 are not enabled")
endif()

set(EXO_WEBVIEW2_INCLUDE "${EXO_WEBVIEW2_SDK_ROOT}/build/native/include")
set(EXO_WEBVIEW2_STATIC "${EXO_WEBVIEW2_SDK_ROOT}/build/native/x64/WebView2LoaderStatic.lib")
file(SHA256 "${EXO_WEBVIEW2_INCLUDE}/WebView2.h" EXO_WEBVIEW2_HEADER_HASH)
file(SHA256 "${EXO_WEBVIEW2_INCLUDE}/WebView2EnvironmentOptions.h" EXO_WEBVIEW2_OPTIONS_HASH)
file(SHA256 "${EXO_WEBVIEW2_STATIC}" EXO_WEBVIEW2_LOADER_HASH)
if(NOT EXO_WEBVIEW2_HEADER_HASH STREQUAL "4e47763725f507235e8a12f35b9f41d7e348586153414c39fc1e9108875c181f"
   OR NOT EXO_WEBVIEW2_OPTIONS_HASH STREQUAL "f422e264f7c73e65f5ca5013e032e4d3f97cd588eb7c69e1b84a3dd6b07a442a"
   OR NOT EXO_WEBVIEW2_LOADER_HASH STREQUAL "4548e52f78e651651b96b42640b1c75c22e66568c7ac2966bddda2be9d23e45e")
  message(FATAL_ERROR "The WebView2 SDK does not match the pinned header and static loader")
endif()

add_library(exo_webview2_loader STATIC IMPORTED)
set_target_properties(exo_webview2_loader PROPERTIES
  IMPORTED_LOCATION "${EXO_WEBVIEW2_STATIC}"
  INTERFACE_INCLUDE_DIRECTORIES "${EXO_WEBVIEW2_INCLUDE}")
