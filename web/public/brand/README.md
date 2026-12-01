# AI Task Hub icon

The mark combines a conversation bubble, a document outline, a confirmation checkmark, and an idea spark. It represents turning a conversation into a reviewed requirement.

## Assets

| File                                               | Purpose                                                                 |
| -------------------------------------------------- | ----------------------------------------------------------------------- |
| [icon.svg](icon.svg)                               | Editable vector master, application navigation, README, and SVG favicon |
| [icon.png](icon.png)                               | 1024 × 1024 PNG for project directories and profile images              |
| [../favicon.ico](../favicon.ico)                   | Browser fallback containing 16, 32, and 48 px icons                     |
| [../favicon-32x32.png](../favicon-32x32.png)       | 32 × 32 PNG favicon                                                     |
| [../apple-touch-icon.png](../apple-touch-icon.png) | 180 × 180 icon with an opaque background for Apple home screens         |

## Design

- Background: `#132522`.
- Document outline: `#F1F8F5`.
- Checkmark and spark: `#78E7BE`.
- Keep the square aspect ratio and the existing space around the mark.
- Use the same icon on light and dark backgrounds.

The SVG is the source of truth. Raster assets were rendered from it with Sharp; the ICO packages the 16, 32, and 48 px PNG renders. When changing the master, regenerate the raster exports at their listed sizes. Flatten the Apple touch icon onto the background color.

These original vector assets are included under this repository's [MIT license](../../../LICENSE).
