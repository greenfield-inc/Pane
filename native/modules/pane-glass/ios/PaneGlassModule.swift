import ExpoModulesCore

public final class PaneGlassModule: Module {
  public func definition() -> ModuleDefinition {
    Name("PaneGlass")

    Constant("available") { true }
    // True where the system has Liquid Glass (UIGlassEffect, iOS 26); older iOS gets a system blur.
    Constant("liquid") { () -> Bool in
      if #available(iOS 26.0, *) { return true }
      return false
    }

    View(PaneGlassView.self) {
      Prop("variant") { (view: PaneGlassView, value: String) in
        view.variant = value
      }

      Prop("tint") { (view: PaneGlassView, value: UIColor?) in
        view.tint = value
      }

      Prop("interactive") { (view: PaneGlassView, value: Bool) in
        view.interactive = value
      }

      Prop("scheme") { (view: PaneGlassView, value: String) in
        view.scheme = value
      }

      Prop("cornerRadius") { (view: PaneGlassView, value: Double?) in
        view.cornerRadiusOverride = value.map { CGFloat($0) }
      }
    }
  }
}
