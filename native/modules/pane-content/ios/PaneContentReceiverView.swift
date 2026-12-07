import ExpoModulesCore
import UIKit
import UniformTypeIdentifiers

/// Wraps a composer and takes the images and files pasted or dropped into it.
/// React Native's text box pastes text only, so when the clipboard holds an
/// image the text box declines Paste and UIKit asks the views above it: this
/// one accepts, so the edit menu still offers Paste. Drops (iPad, or within the
/// app) come through a drop interaction. Each item is copied into the app's
/// cache and JavaScript gets its `file://` path, name, type and size.
final class PaneContentReceiverView: ExpoView, UIDropInteractionDelegate {
  let onReceive = EventDispatcher()
  let onDragActive = EventDispatcher()

  /// `image/*` for images only, or `*/*` for any file.
  var mimeTypes: [String] = ["image/*"]
  /// False while the composer can't take anything.
  var receiving = true

  /// The image types an agent reads, best first; anything else is converted to PNG.
  private static let readable: [UTType] = [.png, .jpeg, .gif, .webP]
  private static let folderName = "pane-received"
  /// The most one paste or drop may bring, and the largest single item, so a sender can't fill the phone.
  private static let maxItems = 20
  private static let maxBytes = 200 * 1024 * 1024
  private static let keepSeconds: TimeInterval = 24 * 60 * 60

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    addInteraction(UIDropInteraction(delegate: self))
  }

  private var anyFile: Bool { mimeTypes.contains("*/*") }

  private func accepts(_ provider: NSItemProvider) -> Bool {
    if provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) { return true }
    guard anyFile else { return false }
    // Any file, but not plain text or a link: those belong to the text box.
    if provider.hasItemConformingToTypeIdentifier(UTType.text.identifier) || provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) { return false }
    return provider.hasItemConformingToTypeIdentifier(UTType.data.identifier)
  }

  // MARK: Paste

  override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
    if action == #selector(UIResponderStandardEditActions.paste(_:)) {
      // `hasImages` reads no content, so it shows no paste prompt.
      return receiving && UIPasteboard.general.hasImages
    }
    return super.canPerformAction(action, withSender: sender)
  }

  override func paste(_ sender: Any?) {
    load(UIPasteboard.general.itemProviders.filter { accepts($0) })
  }

  // MARK: Drop

  func dropInteraction(_ interaction: UIDropInteraction, canHandle session: UIDropSession) -> Bool {
    receiving && session.items.contains { accepts($0.itemProvider) }
  }

  func dropInteraction(_ interaction: UIDropInteraction, sessionDidEnter session: UIDropSession) {
    onDragActive(["active": true])
  }

  func dropInteraction(_ interaction: UIDropInteraction, sessionDidUpdate session: UIDropSession) -> UIDropProposal {
    UIDropProposal(operation: .copy)
  }

  func dropInteraction(_ interaction: UIDropInteraction, sessionDidExit session: UIDropSession) {
    onDragActive(["active": false])
  }

  func dropInteraction(_ interaction: UIDropInteraction, sessionDidEnd session: UIDropSession) {
    onDragActive(["active": false])
  }

  func dropInteraction(_ interaction: UIDropInteraction, performDrop session: UIDropSession) {
    load(session.items.map { $0.itemProvider }.filter { accepts($0) })
  }

  // MARK: Copying

  private func load(_ offered: [NSItemProvider]) {
    guard !offered.isEmpty else { return }
    let providers = Array(offered.prefix(Self.maxItems))
    let group = DispatchGroup()
    let copied = Copied()
    for (index, provider) in providers.enumerated() {
      group.enter()
      copy(provider) { file in
        if let file { copied.add(file, at: index) }
        group.leave()
      }
    }
    group.notify(queue: .main) { [weak self] in
      let files = copied.inOrder()
      let failed = providers.count - files.count
      let limit = Self.maxBytes / (1024 * 1024)
      var problems: [String] = []
      if offered.count > providers.count {
        problems.append("Pane takes \(Self.maxItems) items at a time: the other \(offered.count - providers.count) were not added.")
      }
      if failed == 1 && providers.count == 1 {
        problems.append("Pane could not read that item, or it is over \(limit) MB. Nothing was added: try again, or attach it with the attach button.")
      } else if failed > 0 {
        problems.append("Pane could not read \(failed) of \(providers.count) items, or they are over \(limit) MB. They were not added: try again, or attach them with the attach button.")
      }
      var event: [String: Any] = ["files": files]
      if !problems.isEmpty { event["error"] = problems.joined(separator: " ") }
      self?.onReceive(event)
      DispatchQueue.global(qos: .utility).async { Self.sweep() }
    }
  }

  /// Deletes copies older than a day; newer ones may still be uploading. Runs at start and after every copy.
  static func sweep() {
    guard let folder = receivedFolder(), let copies = try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.contentModificationDateKey]) else { return }
    let cutoff = Date().addingTimeInterval(-keepSeconds)
    for copy in copies {
      let modified = (try? copy.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
      if modified < cutoff { try? FileManager.default.removeItem(at: copy) }
    }
  }

  private static func receivedFolder() -> URL? {
    FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first?.appendingPathComponent(folderName, isDirectory: true)
  }

  /// Copies one item into the cache and reports it, or nil when it can't be read.
  private func copy(_ provider: NSItemProvider, done: @escaping ([String: Any]?) -> Void) {
    let registered = provider.registeredTypeIdentifiers.compactMap { UTType($0) }
    let isImage = provider.hasItemConformingToTypeIdentifier(UTType.image.identifier)
    let type: UTType? = isImage
      ? Self.readable.first { wanted in registered.contains { $0.conforms(to: wanted) } }
      : registered.first { $0.conforms(to: .data) }
    let suggested = provider.suggestedName

    if let type {
      // The file UIKit hands over is deleted when this block returns, so copy it inside.
      provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, _ in
        let size = url.flatMap { try? $0.resourceValues(forKeys: [.fileSizeKey]).fileSize } ?? 0
        guard let url, size <= Self.maxBytes, let destination = Self.destination(suggested, type: type, image: isImage) else {
          done(nil)
          return
        }
        do {
          try FileManager.default.copyItem(at: url, to: destination)
          done(Self.describe(destination, type: type))
        } catch {
          // A copy that failed leaves nothing behind.
          try? FileManager.default.removeItem(at: destination.deletingLastPathComponent())
          done(nil)
        }
      }
      return
    }
    guard isImage, provider.canLoadObject(ofClass: UIImage.self) else {
      done(nil)
      return
    }
    // HEIC and other formats agents don't read: hand over a PNG.
    provider.loadObject(ofClass: UIImage.self) { object, _ in
      guard let image = object as? UIImage, let data = image.pngData(), data.count <= Self.maxBytes, let destination = Self.destination(suggested, type: .png, image: true) else {
        done(nil)
        return
      }
      do {
        try data.write(to: destination)
        done(Self.describe(destination, type: .png))
      } catch {
        try? FileManager.default.removeItem(at: destination.deletingLastPathComponent())
        done(nil)
      }
    }
  }

  private static func destination(_ suggested: String?, type: UTType, image: Bool) -> URL? {
    guard let received = receivedFolder() else { return nil }
    let folder = received.appendingPathComponent(UUID().uuidString, isDirectory: true)
    do {
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    } catch {
      return nil
    }
    let cleaned = (suggested ?? "").components(separatedBy: CharacterSet(charactersIn: "/\\:")).last?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    var name = cleaned.isEmpty ? "\(image ? "image" : "file")-\(Int(Date().timeIntervalSince1970 * 1000))" : String(cleaned.prefix(120))
    // `photo.jpg` already says JPEG, though the type's own extension is `jpeg`: add one only when the name's doesn't fit.
    let named = UTType(filenameExtension: (name as NSString).pathExtension)
    if let ext = type.preferredFilenameExtension, named?.conforms(to: type) != true {
      name += ".\(ext)"
    }
    return folder.appendingPathComponent(name)
  }

  private static func describe(_ file: URL, type: UTType) -> [String: Any] {
    let size = (try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
    return [
      "uri": file.absoluteString,
      "name": file.lastPathComponent,
      "mimeType": type.preferredMIMEType ?? "application/octet-stream",
      "size": size,
    ]
  }
}

/// The copies made so far; items load on background queues, in any order.
private final class Copied {
  private let lock = NSLock()
  private var files: [Int: [String: Any]] = [:]

  func add(_ file: [String: Any], at index: Int) {
    lock.lock()
    files[index] = file
    lock.unlock()
  }

  func inOrder() -> [[String: Any]] {
    lock.lock()
    defer { lock.unlock() }
    return files.keys.sorted().compactMap { files[$0] }
  }
}
