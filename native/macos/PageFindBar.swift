import AppKit
import WebKit

@MainActor
protocol PageFinding: AnyObject {
    var pageFindBar: PageFindBar { get }
    var searchablePage: WKWebView { get }
}

/// 원문 창과 피드·리더 화면에서 같은 찾기 조작을 쓴다.
@MainActor
final class PageFindBar: NSVisualEffectView, NSSearchFieldDelegate {
    private let query = NSSearchField()
    private let status = NSTextField(labelWithString: "")
    private weak var page: WKWebView?
    private var revision = 0

    init() {
        super.init(frame: .zero)
        material = .popover
        blendingMode = .withinWindow
        wantsLayer = true
        layer?.cornerRadius = 10
        layer?.masksToBounds = true
        isHidden = true

        query.placeholderString = NativeLanguage.text("페이지에서 찾기", "Find in page")
        query.setAccessibilityLabel(query.placeholderString)
        query.delegate = self
        query.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        query.widthAnchor.constraint(greaterThanOrEqualToConstant: 145).isActive = true
        status.textColor = .secondaryLabelColor
        status.font = .systemFont(ofSize: 11)

        let previous = button("chevron.up", NativeLanguage.text("이전 결과", "Previous match"), #selector(findPrevious))
        let next = button("chevron.down", NativeLanguage.text("다음 결과", "Next match"), #selector(findNext))
        let close = button("xmark", NativeLanguage.text("찾기 닫기", "Close find"), #selector(closeFind))
        let row = NSStackView(views: [query, status, previous, next, close])
        row.alignment = .centerY
        row.spacing = 6
        row.edgeInsets = NSEdgeInsets(top: 6, left: 8, bottom: 6, right: 8)
        row.translatesAutoresizingMaskIntoConstraints = false
        addSubview(row)
        NSLayoutConstraint.activate([
            row.leadingAnchor.constraint(equalTo: leadingAnchor), row.trailingAnchor.constraint(equalTo: trailingAnchor),
            row.topAnchor.constraint(equalTo: topAnchor), row.bottomAnchor.constraint(equalTo: bottomAnchor),
        ])
    }

    required init?(coder: NSCoder) { fatalError("init(coder:)") }

    private func button(_ symbol: String, _ label: String, _ action: Selector) -> NSButton {
        let button = NSButton(image: NSImage(systemSymbolName: symbol, accessibilityDescription: label) ?? NSImage(), target: self, action: action)
        button.bezelStyle = .texturedRounded
        button.toolTip = label
        button.setAccessibilityLabel(label)
        return button
    }

    func show(in view: WKWebView) {
        let opening = isHidden
        isHidden = false
        if opening || page !== view { page = view; search() }
        window?.makeFirstResponder(query)
        query.currentEditor()?.selectAll(nil)
    }

    func follow(_ view: WKWebView) {
        guard !isHidden, page !== view else { return }
        page = view
        search()
    }

    func didLoad(_ view: WKWebView) {
        if !isHidden, page === view { search() }
    }

    func step(in view: WKWebView, backwards: Bool) {
        if isHidden { show(in: view); return }
        page = view
        search(backwards: backwards)
    }

    func controlTextDidChange(_ notification: Notification) {
        revision += 1
        let pending = revision
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.12) { [weak self] in
            guard let self, self.revision == pending,
                  (self.query.currentEditor() as? NSTextView)?.hasMarkedText() != true else { return }
            self.search()
        }
    }

    func control(_ control: NSControl, textView: NSTextView, doCommandBy commandSelector: Selector) -> Bool {
        guard !textView.hasMarkedText() else { return false }
        if commandSelector == #selector(NSResponder.cancelOperation(_:)) { closeFind(); return true }
        if commandSelector == #selector(NSResponder.insertNewline(_:)) {
            search(backwards: NSApp.currentEvent?.modifierFlags.contains(.shift) == true)
            return true
        }
        return false
    }

    @objc private func findPrevious() { search(backwards: true) }
    @objc private func findNext() { search() }

    @objc private func closeFind() {
        revision += 1
        isHidden = true
        if let page { window?.makeFirstResponder(page) }
        page = nil
    }

    private func search(backwards: Bool = false) {
        revision += 1
        let request = revision
        let text = query.stringValue
        status.stringValue = ""
        guard !isHidden, let page, !text.isEmpty else { return }
        let configuration = WKFindConfiguration()
        configuration.backwards = backwards
        page.find(text, configuration: configuration) { [weak self] result in
            guard let self, self.revision == request else { return }
            self.status.stringValue = result.matchFound ? "" : NativeLanguage.text("결과 없음", "No matches")
        }
    }
}
