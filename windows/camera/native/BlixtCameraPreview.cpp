#include "pch.h"
#include "BlixtCamera.h"
#include "CameraQrDecoder.h"
#include <react/components/BlixtCameraSpec/BlixtCameraPreview.g.h>
#include <AutoDraw.h>
#include <winrt/Microsoft.ReactNative.Composition.Experimental.h>
#include <winrt/Windows.Devices.Enumeration.h>
#include <winrt/Windows.Foundation.Collections.h>
#include <winrt/Windows.Graphics.Imaging.h>
#include <winrt/Windows.Media.Capture.h>
#include <winrt/Windows.Media.Capture.Frames.h>
#include <winrt/Windows.Media.MediaProperties.h>
#include <d2d1_1.h>
#include <atomic>
#include <chrono>
#include <functional>
#include <vector>

namespace CameraReact = winrt::Microsoft::ReactNative;
namespace Comp = winrt::Microsoft::ReactNative::Composition;
namespace Exp = winrt::Microsoft::ReactNative::Composition::Experimental;
using namespace winrt::Windows::Foundation;
using namespace winrt::Windows::Media::Capture;
using namespace winrt::Windows::Media::Capture::Frames;
using namespace winrt::Windows::Graphics::Imaging;
using namespace std::chrono_literals;

namespace Blixt {
namespace {
struct __declspec(uuid("5B0D3235-4DBA-4D44-865E-8F1D0E4FD04D")) MemoryBufferByteAccess : ::IUnknown {
  virtual HRESULT __stdcall GetBuffer(uint8_t **buffer, uint32_t *capacity) = 0;
};

struct CameraFrame {
  int width{};
  int height{};
  std::vector<uint8_t> pixels;
  std::string value;
};

// One capture session owns its reader and decoder. Frame callbacks never touch
// the Fabric view; they send bounded, generation-checked work to the UI thread.
struct CameraSession : std::enable_shared_from_this<CameraSession> {
  winrt::apartment_context ownerApartment;
  std::atomic<bool> cancelled{false};
  std::atomic<bool> uiPending{false};
  std::atomic_flag processing = ATOMIC_FLAG_INIT;
  MediaCapture capture{nullptr};
  MediaFrameReader reader{nullptr};
  winrt::event_token arrived{};
  winrt::event_token failed{};
  CameraQrDecoder decoder;
  bool delivered{false};
  std::chrono::steady_clock::time_point lastFrame{};
  std::chrono::steady_clock::time_point lastDecode{};
  std::function<void(std::shared_ptr<CameraFrame>)> onFrame;
  std::function<void(std::string)> onError;

  IAsyncAction Start(winrt::hstring deviceID) {
    auto lifetime = shared_from_this();
    MediaCaptureInitializationSettings settings;
    settings.VideoDeviceId(deviceID);
    settings.StreamingCaptureMode(StreamingCaptureMode::Video);
    settings.MemoryPreference(MediaCaptureMemoryPreference::Cpu);
    settings.SharingMode(MediaCaptureSharingMode::SharedReadOnly);
    capture = MediaCapture();
    co_await capture.InitializeAsync(settings);
    if (cancelled) co_return;
    failed = capture.Failed([weak = weak_from_this()](auto const &, auto const &args) {
      if (auto self = weak.lock(); self && !self->cancelled.exchange(true))
        self->onError(winrt::to_string(args.Message()));
    });
    MediaFrameSource source{nullptr};
    for (auto const &entry : capture.FrameSources()) {
      if (entry.Value().Info().SourceKind() == MediaFrameSourceKind::Color) {
        source = entry.Value();
        if (source.Info().MediaStreamType() == MediaStreamType::VideoPreview) break;
      }
    }
    if (!source) throw winrt::hresult_error(E_FAIL, L"The selected camera has no color video stream.");
    const auto format = source.CurrentFormat().VideoFormat();
    const double scale = std::min(1.0, 1280.0 / std::max(format.Width(), format.Height()));
    BitmapSize size{std::max(1u, static_cast<uint32_t>(format.Width() * scale)),
                    std::max(1u, static_cast<uint32_t>(format.Height() * scale))};
    reader = co_await capture.CreateFrameReaderAsync(source,
        winrt::Windows::Media::MediaProperties::MediaEncodingSubtypes::Bgra8(), size);
    if (cancelled) co_return;
    reader.AcquisitionMode(MediaFrameReaderAcquisitionMode::Realtime);
    arrived = reader.FrameArrived([weak = weak_from_this()](auto const &sender, auto const &) {
      if (auto self = weak.lock()) self->FrameArrived(sender);
    });
    const auto status = co_await reader.StartAsync();
    if (status != MediaFrameReaderStartStatus::Success)
      throw winrt::hresult_error(E_FAIL, L"Could not start the camera. Close other camera apps and retry.");
  }

  IAsyncAction Stop() {
    auto lifetime = shared_from_this();
    cancelled = true;
    // MediaCapture is created on the UI apartment. Removing its Failed handler
    // and closing it on a worker thread raises RPC_E_WRONG_THREAD (and can AV).
    // StopAsync still yields without blocking the UI, then resumes here.
    co_await ownerApartment;
    if (reader) {
      if (arrived.value) reader.FrameArrived(arrived);
      try { co_await reader.StopAsync(); } catch (...) {}
      reader.Close();
      reader = nullptr;
    }
    if (capture) {
      if (failed.value) capture.Failed(failed);
      capture.Close();
      capture = nullptr;
    }
  }

  static winrt::fire_and_forget Dispose(std::shared_ptr<CameraSession> session) {
    try { co_await session->Stop(); } catch (...) {}
  }

  void FrameArrived(MediaFrameReader const &sender) noexcept {
    if (cancelled || processing.test_and_set()) return;
    struct Unlock { std::atomic_flag &flag; ~Unlock() { flag.clear(); } } unlock{processing};
    try {
      const auto now = std::chrono::steady_clock::now();
      if (now - lastFrame < 66ms || uiPending) return;
      lastFrame = now;
      auto reference = sender.TryAcquireLatestFrame();
      if (!reference) return;
      auto video = reference.VideoMediaFrame();
      auto original = video ? video.SoftwareBitmap() : nullptr;
      if (!original) { reference.Close(); return; }
      auto bitmap = original;
      if (bitmap.BitmapPixelFormat() != BitmapPixelFormat::Bgra8)
        bitmap = SoftwareBitmap::Convert(original, BitmapPixelFormat::Bgra8, BitmapAlphaMode::Ignore);
      auto frame = std::make_shared<CameraFrame>();
      frame->width = bitmap.PixelWidth();
      frame->height = bitmap.PixelHeight();
      if (frame->width <= 0 || frame->height <= 0 || frame->width > 4096 || frame->height > 4096)
        throw winrt::hresult_error(E_FAIL, L"Unsupported camera frame size.");
      {
        auto buffer = bitmap.LockBuffer(BitmapBufferAccessMode::Read);
        auto memory = buffer.CreateReference();
        uint8_t *bytes{};
        uint32_t capacity{};
        winrt::check_hresult(memory.as<MemoryBufferByteAccess>()->GetBuffer(&bytes, &capacity));
        const auto plane = buffer.GetPlaneDescription(0);
        const int rowBytes = frame->width * 4;
        if (plane.StartIndex < 0 || plane.Stride < rowBytes ||
            static_cast<uint64_t>(plane.StartIndex) + static_cast<uint64_t>(plane.Stride) * (frame->height - 1) + rowBytes > capacity)
          throw winrt::hresult_error(E_FAIL, L"Invalid camera pixel buffer.");
        frame->pixels.resize(static_cast<size_t>(rowBytes) * frame->height);
        for (int y = 0; y < frame->height; ++y)
          memcpy(frame->pixels.data() + y * rowBytes, bytes + plane.StartIndex + y * plane.Stride, rowBytes);
        memory.Close();
        buffer.Close();
      }
      if (bitmap != original) bitmap.Close();
      original.Close();
      reference.Close();
      if (!delivered && now - lastDecode >= 200ms) {
        lastDecode = now;
        frame->value = decoder.Decode(frame->pixels.data(), frame->width, frame->height, frame->width * 4);
        delivered = !frame->value.empty();
      }
      if (!cancelled) {
        uiPending = true;
        onFrame(std::move(frame));
      }
    } catch (winrt::hresult_error const &error) {
      if (!cancelled.exchange(true)) onError(winrt::to_string(error.message()));
    } catch (...) {
      if (!cancelled.exchange(true)) onError("Could not process the camera image.");
    }
  }
};

bool AppInForeground() noexcept {
  const auto window = GetForegroundWindow();
  DWORD process{};
  GetWindowThreadProcessId(window, &process);
  return window && process == GetCurrentProcessId() && !IsIconic(window);
}

struct CameraPreview : winrt::implements<CameraPreview, IInspectable>,
    BlixtCameraCodegen::BaseBlixtCameraPreview<CameraPreview> {
  CameraReact::ReactContext context;
  Exp::ICompositionContext compositor{nullptr};
  winrt::Microsoft::UI::Composition::SpriteVisual visual{nullptr};
  Exp::IDrawingSurfaceBrush surface{nullptr};
  winrt::Microsoft::UI::Dispatching::DispatcherQueueTimer timer{nullptr};
  std::shared_ptr<CameraSession> session;
  uint64_t generation{};
  bool mounted{}, active{}, foreground{}, running{}, failed{};
  std::string deviceID;
  int surfaceWidth{}, surfaceHeight{};

  void Initialize(CameraReact::ComponentView const &view) noexcept override {
    context = CameraReact::ReactContext(view.ReactContext());
    compositor = view.as<Comp::Experimental::IInternalComponentView>().CompositionContext();
    const auto weak = get_weak();
    view.Mounted([weak](auto const &, auto const &) {
      if (auto self = weak.get()) {
        self->mounted = true;
        self->timer.Start();
        self->Refresh();
      }
    });
    view.Unmounted([weak](auto const &, auto const &) {
      if (auto self = weak.get()) {
        self->mounted = false;
        self->timer.Stop();
        self->Refresh();
      }
    });
    timer = winrt::Microsoft::UI::Dispatching::DispatcherQueue::GetForCurrentThread().CreateTimer();
    timer.Interval(250ms);
    timer.Tick([weak](auto const &, auto const &) { if (auto self = weak.get()) self->Refresh(); });
  }

  winrt::Microsoft::UI::Composition::Visual CreateVisual(CameraReact::ComponentView const &view) noexcept override {
    visual = view.as<Comp::ComponentView>().Compositor().CreateSpriteVisual();
    // RNW sets the visual's pixel size from the Fabric layout. A relative
    // adjustment would add the parent's size a second time and crop the image.
    return visual;
  }

  void UpdateProps(CameraReact::ComponentView const &view,
      winrt::com_ptr<BlixtCameraCodegen::BlixtCameraPreviewProps> const &props,
      winrt::com_ptr<BlixtCameraCodegen::BlixtCameraPreviewProps> const &oldProps) noexcept override {
    BaseBlixtCameraPreview::UpdateProps(view, props, oldProps);
    const auto nextDevice = props->deviceID.value_or("");
    const bool nextActive = props->active.value_or(false);
    if (nextDevice != deviceID || active != nextActive) {
      deviceID = nextDevice;
      active = nextActive;
      failed = false;
      Refresh(true);
    }
  }

  void Refresh(bool force = false) noexcept {
    const bool next = mounted && AppInForeground();
    // Also stop when a mounted view is removed while the app stays foreground.
    if (!force && foreground == next) return;
    foreground = next;
    ++generation;
    if (session) session->cancelled = true;
    if (!running) Run();
  }

  winrt::fire_and_forget Run() {
    auto lifetime = get_strong();
    running = true;
    uint64_t processed{};
    do {
      processed = generation;
      if (session) {
        try { co_await session->Stop(); } catch (...) {}
        session.reset();
      }
      if (processed != generation) continue;
      if (!mounted || !foreground || !active || failed || deviceID.empty()) continue;
      auto current = std::make_shared<CameraSession>();
      session = current;
      const auto weak = get_weak();
      const auto dispatcher = context.UIDispatcher();
      current->onFrame = [weak, dispatcher, processed, weakSession = std::weak_ptr(current)](auto frame) {
        dispatcher.Post([weak, processed, weakSession, frame] {
          if (auto current = weakSession.lock()) current->uiPending = false;
          if (auto self = weak.get(); self && self->generation == processed && self->mounted && self->active && self->foreground) {
            try {
              self->Draw(*frame);
              if (!frame->value.empty() && self->EventEmitter())
                self->EventEmitter()->onRead({std::move(frame->value)});
            } catch (...) { self->ReportError(processed, "Could not display the camera preview."); }
          }
        });
      };
      current->onError = [weak, dispatcher, processed](std::string message) {
        dispatcher.Post([weak, processed, message] {
          if (auto self = weak.get()) self->ReportError(processed, message);
        });
      };
      try { co_await current->Start(winrt::to_hstring(deviceID)); }
      catch (winrt::hresult_error const &error) { ReportError(processed, winrt::to_string(error.message())); }
      catch (...) { ReportError(processed, "Could not start the camera."); }
    } while (processed != generation);
    running = false;
  }

  void ReportError(uint64_t expected, std::string message) {
    if (expected != generation || !mounted || failed) return;
    failed = true;
    if (EventEmitter()) EventEmitter()->onCameraError({std::move(message)});
    Refresh(true);
  }

  void Draw(CameraFrame const &frame) {
    if (!visual) return;
    if (!surface || surfaceWidth != frame.width || surfaceHeight != frame.height) {
      surface = compositor.CreateDrawingSurfaceBrush(
          {static_cast<float>(frame.width), static_cast<float>(frame.height)},
          winrt::Windows::Graphics::DirectX::DirectXPixelFormat::B8G8R8A8UIntNormalized,
          winrt::Windows::Graphics::DirectX::DirectXAlphaMode::Ignore);
      surface.Stretch(Exp::CompositionStretch::Uniform);
      surface.HorizontalAlignmentRatio(0.5f);
      surface.VerticalAlignmentRatio(0.5f);
      visual.Brush(Exp::MicrosoftCompositionContextHelper::InnerBrush(surface));
      surfaceWidth = frame.width;
      surfaceHeight = frame.height;
    }
    POINT offset{};
    ::Microsoft::ReactNative::Composition::AutoDrawDrawingSurface draw(surface, 1.0f, &offset);
    auto target = draw.GetRenderTarget();
    if (!target) return;
    target->SetTransform(D2D1::Matrix3x2F::Translation(static_cast<float>(offset.x), static_cast<float>(offset.y)));
    const auto properties = D2D1::BitmapProperties(D2D1::PixelFormat(DXGI_FORMAT_B8G8R8A8_UNORM, D2D1_ALPHA_MODE_IGNORE));
    winrt::com_ptr<ID2D1Bitmap> bitmap;
    winrt::check_hresult(target->CreateBitmap(D2D1::SizeU(frame.width, frame.height), frame.pixels.data(), frame.width * 4, properties, bitmap.put()));
    target->DrawBitmap(bitmap.get());
  }

  ~CameraPreview() {
    if (timer) timer.Stop();
    if (session) CameraSession::Dispose(std::move(session));
  }
};
} // namespace

void RegisterCameraPreview(CameraReact::IReactPackageBuilder const &builder) {
  BlixtCameraCodegen::RegisterBlixtCameraPreviewNativeComponent<CameraPreview>(builder, nullptr);
}
} // namespace Blixt
