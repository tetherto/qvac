# 📦 Model Changes v0.27.0

## Added Models

```
MMPROJ_VISIONPSY2_490M_MULTIMODAL_Q8_0
MMPROJ_VISIONPSY2_850M_MULTIMODAL_Q8_0
SDXS_512_TINYSDDISTILLED_0_4B_Q8_0
VISIONPSY2_490M_MULTIMODAL_Q4_K_M
VISIONPSY2_490M_MULTIMODAL_Q8_0
VISIONPSY2_850M_MULTIMODAL_Q4_K_M
VISIONPSY2_850M_MULTIMODAL_Q8_0
```

## Updated Models

These constants keep their names and point at Laya files in the format `@qvac/decision-ggml` loads.

```
LAYA_421M_F16
LAYA_421M_Q8_0
LAYA_MULTILINGUAL_322M_F16
LAYA_MULTILINGUAL_322M_Q8_0
LAYA_TYPED_DECISIONS_421M_F16
LAYA_TYPED_DECISIONS_421M_Q8_0
```

---

### Related PRs

- [#6212](https://github.com/tetherto/qvac/pull/6212) - Add VisionPsy2 model constants and export the catalog view
- [#6261](https://github.com/tetherto/qvac/pull/6261) - Point the VisionPsy2 constants at the fixed chat template
- [#6233](https://github.com/tetherto/qvac/pull/6233) - Run SDK decisions on @qvac/decision-ggml, with media input and model capabilities
