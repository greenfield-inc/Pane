import SwiftUI
import WidgetKit

/// The three Pane widgets the widget gallery offers. They share one snapshot
/// file and one timeline (Snapshot.swift, Timeline.swift) and differ only in
/// what they draw from it. The Live Activity board (LiveBoardActivity.swift)
/// is drawn here too; the app starts it, so it is not in the gallery.
@main
struct PaneWidgetsBundle: WidgetBundle {
  var body: some Widget {
    RecentWidget()
    NeedsYouWidget()
    StatusBoardWidget()
    if #available(iOS 18.0, *) {
      LiveBoardWatchWidget()
    } else {
      LiveBoardWidget()
    }
  }
}
