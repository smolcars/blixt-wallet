#include "pch.h"
#include <NativeBlixtCameraSpec.g.h>
#include <winrt/Windows.Devices.Enumeration.h>
#include <winrt/Windows.Foundation.Collections.h>
#include <winrt/Windows.Foundation.Metadata.h>
#include <winrt/Windows.Media.Capture.h>
#include <winrt/Windows.Security.Authorization.AppCapabilityAccess.h>

namespace CameraReact = winrt::Microsoft::ReactNative;
using namespace winrt::Windows::Devices::Enumeration;
using namespace winrt::Windows::Media::Capture;
using namespace winrt::Windows::Security::Authorization::AppCapabilityAccess;
using CameraDevice = BlixtCameraCodegen::BlixtCameraSpec_CameraDevice;

namespace {
winrt::fire_and_forget RequestPermission(CameraReact::ReactPromise<bool> promise) {
  MediaCapture capture{nullptr};
  try {
    // A status query cannot request consent. Ask for the declared capability on
    // the UI thread, independently of device availability or capture startup.
    // Windows decides whether to prompt or preserve an existing denial/policy.
    if (winrt::Windows::Foundation::Metadata::ApiInformation::IsTypePresent(
            L"Windows.Security.Authorization.AppCapabilityAccess.AppCapability")) {
      const auto capability = AppCapability::Create(L"webcam");
      const auto access = co_await capability.RequestAccessAsync();
      if (access == AppCapabilityAccessStatus::NotDeclaredByApp) {
        promise.Reject(CameraReact::ReactError{"E_CAMERA", "The application does not declare webcam access."});
      } else {
        promise.Resolve(access == AppCapabilityAccessStatus::Allowed);
      }
      co_return;
    }

    // Windows 10 1809 predates AppCapability. InitializeAsync is its consent
    // path; do not short-circuit it using DeviceAccessInformation.CurrentStatus.
    const auto devices = co_await DeviceInformation::FindAllAsync(DeviceClass::VideoCapture);
    if (devices.Size() == 0) {
      // Device discovery supplies the separate "no camera" state in JS.
      promise.Resolve(true);
      co_return;
    }
    MediaCaptureInitializationSettings settings;
    settings.VideoDeviceId(devices.GetAt(0).Id());
    settings.StreamingCaptureMode(StreamingCaptureMode::Video);
    settings.SharingMode(MediaCaptureSharingMode::SharedReadOnly);
    capture = MediaCapture();
    // Called on the UI apartment so Windows can display its consent prompt.
    co_await capture.InitializeAsync(settings);
    capture.Close();
    capture = nullptr;
    promise.Resolve(true);
  } catch (winrt::hresult_error const &error) {
    if (capture) capture.Close();
    if (error.code() == E_ACCESSDENIED) promise.Resolve(false);
    else promise.Reject(CameraReact::ReactError{"E_CAMERA", winrt::to_string(error.message())});
  } catch (...) {
    if (capture) capture.Close();
    promise.Reject(CameraReact::ReactError{"E_CAMERA", "Could not request camera access."});
  }
}

winrt::fire_and_forget GetDevices(CameraReact::ReactPromise<std::vector<CameraDevice>> promise) {
  try {
    const auto devices = co_await DeviceInformation::FindAllAsync(DeviceClass::VideoCapture);
    std::vector<CameraDevice> result;
    for (const auto &device : devices) {
      if (device.IsEnabled()) result.push_back({winrt::to_string(device.Id()), winrt::to_string(device.Name())});
    }
    promise.Resolve(std::move(result));
  } catch (winrt::hresult_error const &error) {
    promise.Reject(CameraReact::ReactError{"E_CAMERA", winrt::to_string(error.message())});
  } catch (...) {
    promise.Reject(CameraReact::ReactError{"E_CAMERA", "Could not list cameras."});
  }
}
} // namespace

REACT_TURBO_MODULE(BlixtCameraModule, L"NativeBlixtCamera")
struct BlixtCameraModule {
  using ModuleSpec = BlixtCameraCodegen::BlixtCameraSpec;
  CameraReact::ReactContext m_context;
  REACT_INIT(Initialize)
  void Initialize(CameraReact::ReactContext const &context) noexcept { m_context = context; }

  REACT_METHOD(requestPermission)
  void requestPermission(CameraReact::ReactPromise<bool> promise) noexcept {
    m_context.UIDispatcher().Post([promise]() { RequestPermission(promise); });
  }
  REACT_METHOD(getDevices)
  void getDevices(CameraReact::ReactPromise<std::vector<CameraDevice>> promise) noexcept {
    GetDevices(promise);
  }
};
