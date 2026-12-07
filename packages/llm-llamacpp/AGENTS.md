# LLM addon guidance

The addon ships two runtimes from one package: the native Bare addon and the
browser build (WebAssembly + WebGPU). Both compile the same engine C++, so
engine features reach the browser without browser changes. Read
`docs/browser.md` before touching the browser path.

Keep shared what both bindings read or report, so a change lands once:
generation params (`GenerationParamHandlers`), finetune options
(`handlers/FinetuneParamFields.hpp`), fit normalization and unknown reasons
(`model-interface/FitLoadParams.hpp`) and finetune event fields
(`model-interface/FinetuneEventFields.hpp`). What still needs browser work,
and how to check it:

- New or changed addon methods: update the native binding
  (`addon/src/js-interface/binding.cpp`, `addon/src/addon/AddonJs.hpp`, `src/`)
  and the browser binding (`binding.browser.js`,
  `addon/src/js-interface/web/binding.cpp`) together, and their type
  declarations. A new `qvac_web_*` export also goes in the exported functions
  list in `web/CMakeLists.txt`, or the browser engine cannot call it.
- New load-config keys that take a file path: add them to `FILE_KEYS` in
  `browser/load-config.js`, so the browser build mounts the file.
- New prompt input fields: the browser's `parsePrompt`
  (`addon/src/js-interface/web/binding.cpp`) still mirrors native
  `parsePromptInputs`, so mirror the change there.
- `@qvac/fabric` bumps: point the Fabric entry in `web/source-lock.json` at
  the Fabric release the newly installed `@qvac/fabric` is built from, and run
  the web build script. `scripts/__tests__/web-fabric-pin.test.js` checks it.
- Browser behaviour changes: cover them in the `test/unit/browser-*.test.js`
  files and update `docs/browser.md` in place.
- Run the lint and unit-test scripts in `package.json`. For browser C++
  changes, also run the web build script.
