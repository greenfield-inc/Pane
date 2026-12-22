import ExpoModulesCore
import UIKit

/// A system material that React children render on top of. UIGlassEffect (Liquid Glass) on iOS 26
/// and later, a system blur material before that. React's children are mounted into the effect
/// view's `contentView`, as the effect view's header asks (never added to it directly).
final class PaneGlassView: ExpoView {
  /// `regular` or `clear` (clear only differs on Liquid Glass).
  var variant = "regular" { didSet { if variant != oldValue { applyEffect() } } }
  /// The theme's tint over the material. Optional.
  var tint: UIColor? { didSet { if tint != oldValue { applyEffect() } } }
  /// Glass that reacts to touch, for buttons. Liquid Glass only.
  var interactive = false { didSet { if interactive != oldValue { applyEffect() } } }
  /// `light`, `dark` or `system`: the app's theme can differ from the phone's.
  var scheme = "system" { didSet { if scheme != oldValue { applyScheme() } } }
  /// A radius given as a prop; when nil the view's own layer radius (React's borderRadius) is used.
  var cornerRadiusOverride: CGFloat? { didSet { setNeedsLayout() } }

  private let effectView = UIVisualEffectView(effect: nil)
  /// How much of the theme tint's own alpha reaches Liquid Glass: the theme's glass colour is
  /// built to be a translucent fill, which would bury the material at full strength.
  private static let glassTintStrength: CGFloat = 0.35

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    clipsToBounds = false
    effectView.clipsToBounds = true
    effectView.layer.cornerCurve = .continuous
    addSubview(effectView)
    applyEffect()
    applyScheme()
  }

  private func applyScheme() {
    let style: UIUserInterfaceStyle
    switch scheme {
    case "light": style = .light
    case "dark": style = .dark
    default: style = .unspecified
    }
    overrideUserInterfaceStyle = style
    effectView.overrideUserInterfaceStyle = style
  }

  private func applyEffect() {
    if #available(iOS 26.0, *) {
      let glass = UIGlassEffect(style: variant == "clear" ? .clear : .regular)
      glass.isInteractive = interactive
      if let tint = tint {
        glass.tintColor = tint.withAlphaComponent(tint.cgColor.alpha * PaneGlassView.glassTintStrength)
      }
      effectView.contentView.backgroundColor = nil
      effectView.effect = glass
    } else {
      effectView.effect = UIBlurEffect(style: variant == "clear" ? .systemUltraThinMaterial : .systemThinMaterial)
      // A blur has no tint of its own: lay the colour over it, under the children.
      effectView.contentView.backgroundColor = tint
    }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    effectView.frame = bounds
    let radius = min(cornerRadiusOverride ?? layer.cornerRadius, min(bounds.width, bounds.height) / 2)
    if #available(iOS 26.0, *) {
      // Glass is a capsule unless told otherwise, and follows its corner configuration.
      effectView.cornerConfiguration = .corners(radius: .fixed(Double(radius)))
    } else {
      effectView.layer.cornerRadius = radius
    }
  }

  // MARK: React children

  override func mountChildComponentView(_ childComponentView: UIView, index: Int) {
    effectView.contentView.insertSubview(childComponentView, at: min(max(index, 0), effectView.contentView.subviews.count))
  }

  override func unmountChildComponentView(_ childComponentView: UIView, index: Int) {
    childComponentView.removeFromSuperview()
  }
}
