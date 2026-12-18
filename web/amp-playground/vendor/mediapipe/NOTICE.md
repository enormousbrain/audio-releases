# MediaPipe hand tracking assets

The Amp Playground uses @mediapipe/tasks-vision 1.2.3, distributed under the Apache License 2.0. See LICENSE in this directory. Runtime files are copied without modification from the npm package.

Package: https://www.npmjs.com/package/@mediapipe/tasks-vision/v/1.2.3

Source: https://github.com/google-ai-edge/mediapipe

Hand model: https://huggingface.co/litert-community/MediaPipe-HandLandmarker-Full/resolve/main/hand_landmarker.task

Model SHA-256: fbc2a30080c3c557093b5ddfc334698132eb341044ccee322ccf8bcf3607cde1

The model bundle is the HandLandmarker Full model linked from Google's MediaPipe documentation:
https://developers.google.com/edge/mediapipe/solutions/vision/hand_landmarker?tab=Web

All assets are served from the same origin and loaded only when the visitor enables camera gestures. Camera frames are processed on the visitor's device; the playground does not upload or record them.

The WASM source is stored losslessly compressed at vendor-cache/mediapipe/vision_wasm_internal.wasm.gz. Before deployment, node scripts/prepare-amp-runtime.mjs verifies its SHA-256 and restores the original runtime file.

Rebuild all vendor assets: npm install, then node scripts/vendor-camera.mjs. The script verifies the package version and model digest.
