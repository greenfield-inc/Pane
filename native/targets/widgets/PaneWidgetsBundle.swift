import SwiftUI
import WidgetKit

/// The three Pane widgets the widget gallery offers. They share one snapshot
/// file and one timeline (Snapshot.swift, Timeline.swift) and differ only in
/// what they draw from it.
@main
struct PaneWidgetsBundle: WidgetBundle {
  var body: some Widget {
    RecentWidget()
    NeedsYouWidget()
    StatusBoardWidget()
  }
}
