import ExpoModulesCore

/// Content from outside the app for JavaScript. `PaneContentReceiverView`
/// wraps a composer and reports the images and files pasted into it from the
/// edit menu or dropped on it. iPhone has no share into Pane yet, so
/// `takeShared` always answers nothing here.
public class PaneContentModule: Module {
  public func definition() -> ModuleDefinition {
    Name("PaneContent")

    Events("onShare")

    Constant("available") { true }

    OnCreate {
      DispatchQueue.global(qos: .utility).async { PaneContentReceiverView.sweep() }
    }

    AsyncFunction("takeShared") { () -> [String: Any]? in
      nil
    }

    View(PaneContentReceiverView.self) {
      Events("onReceive", "onDragActive")

      Prop("mimeTypes") { (view: PaneContentReceiverView, value: [String]) in
        view.mimeTypes = value
      }

      Prop("receiving") { (view: PaneContentReceiverView, value: Bool) in
        view.receiving = value
      }
    }
  }
}
