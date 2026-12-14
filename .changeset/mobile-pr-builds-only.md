---
---

ci: mobile pull requests build and unit-test only, and run no UI tests. CI only; nothing is released.

- Pull requests build the iOS app and its UI test target for the simulator, build the Android APK and its UI test code, and run the unit, phrase-scan and proof server tests. The iOS device build and every UI test class on both platforms run on pushes to main and nightly; a manual run picks the iOS suite.
- The Rust native builds are cached, keyed on every local crate they are built from.
