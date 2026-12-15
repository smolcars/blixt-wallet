Vendored from https://github.com/dlbeer/quirc at v1.2,
commit `542848dd6b9b0eaa9587bbf25b9bc67bd8a71fca`.

The six files from `lib/` are unmodified. See LICENSE for the ISC license.
Only QR recognition/decoding is compiled; no tools, image loaders or network code.

Compile with `QUIRC_MAX_REGIONS=4096`: the default 254 regions cannot recognize
dense wallet invoices reliably. The native fixtures cover a 1,820-character code.
