#pragma once
#include <windows.h>
namespace Blixt {
// Called before creating React or starting LND. True means exit.
bool RedirectActivation();
void AttachActivationWindow(HWND window);
}
