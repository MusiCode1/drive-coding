import wasmUrl from "onnxruntime-web/ort-wasm-simd-threaded.wasm?url"

/** Match the bundled ONNX Runtime loader and serve the binary from the same origin. */
export const ONNX_WASM_PATHS = { wasm: wasmUrl }

/** Base URL for the openWakeWord ONNX models. MUST NOT have a trailing slash. */
export const ONNX_MODEL_BASE_URL =
  "https://cdn.jsdelivr.net/npm/openwakeword-wasm-browser@0.1.1/models"
