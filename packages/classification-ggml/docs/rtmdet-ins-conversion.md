# Convert RTMDet-Ins-m to GGUF

The converter takes the 80-class COCO instance segmentation checkpoint from
LibreYOLO. Its [model card](https://huggingface.co/LibreYOLO/LibreRTMDetm-seg/blob/db50eb6ea02341d0a3708ff3e71f93f59d07b83c/README.md)
identifies the exact OpenMMLab source checkpoint, its SHA-256, and the Apache-2.0
license. LibreYOLO retains the upstream EMA parameters and repackages the
state dictionary. The converter verifies the input SHA-256 before deserialization.

Download `LibreRTMDetm-seg.pt` from the
[pinned release](https://huggingface.co/LibreYOLO/LibreRTMDetm-seg/tree/db50eb6ea02341d0a3708ff3e71f93f59d07b83c).
With CPU PyTorch, NumPy, and `gguf` installed in a Python environment, run from
`packages/classification-ggml`:

```sh
python scripts/convert-rtmdet-ins.py LibreRTMDetm-seg.pt rtmdet-ins-m-f16.gguf
```

The converter folds batch normalization into convolution weights and biases.
It stores kernels in FP16 and biases in FP32. Use `--precision f32` for a
full-precision reference. The resulting GGUF records the checkpoint and source
revision, image size, class count, and tensor format version. Keep the
[license and notices](https://huggingface.co/LibreYOLO/LibreRTMDetm-seg/tree/db50eb6ea02341d0a3708ff3e71f93f59d07b83c)
with any redistributed conversion.
