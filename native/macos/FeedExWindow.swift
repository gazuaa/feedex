import AppKit
import AuthenticationServices
import WebKit

// FeedEx 화면을 띄우는 창. 웹 보기 자리에는 원문을 직접 연 화면을 겹쳐 놓는다. 웹 안에 넣은 사이트와 달리
// 사이트를 직접 연 화면이라 로그인이 유지되고, 프레임을 막는 사이트도 그대로 보인다.
// FeedEx 화면과 원문 화면은 같은 저장소를 써서 앱을 다시 켜도 로그인이 남는다.

/// 왼쪽 위가 원점인 보기. 웹이 알려 주는 자리(CSS 좌표)를 그대로 쓴다.
private final class FlippedView: NSView {
    override var isFlipped: Bool { true }
}

/// 메시지 통로가 창을 붙잡아 두지 않게 한다.
private final class WeakMessages: NSObject, WKScriptMessageHandler {
    weak var target: WKScriptMessageHandler?
    init(_ target: WKScriptMessageHandler) { self.target = target }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.userContentController(controller, didReceive: message)
    }
}

/// 알림 요청은 응답을 돌려주는 별도 통로로 받는다. 브라우저 Notification API를 거치지 않는다.
private final class WeakNotificationMessages: NSObject, WKScriptMessageHandlerWithReply {
    weak var target: (any WKScriptMessageHandlerWithReply)?
    init(_ target: any WKScriptMessageHandlerWithReply) { self.target = target }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
        guard let target else { replyHandler(nil, NativeLanguage.text("앱 창이 닫혔습니다.", "The app window closed.")); return }
        target.userContentController(controller, didReceive: message, replyHandler: replyHandler)
    }
}

func sameOrigin(_ url: URL?, _ other: URL) -> Bool {
    guard let url else { return false }
    return url.scheme == other.scheme && url.host == other.host && (url.port ?? -1) == (other.port ?? -1)
}

/// 다른 앱이나 화면에서 열어도 되는 주소. 웹 주소만 받는다.
/// 원문 화면에서 기사 본문으로 보이는 글자를 고른다. 본문 영역을 못 찾으면 화면 전체 글자를 쓴다.
let articleTextScript = """
(() => {
  const read = (node) => (node && node.innerText || '').trim();
  const longest = (selector) => [...document.querySelectorAll(selector)].map(read).filter((text) => text.length > 200).sort((a, b) => b.length - a.length)[0];
  const text = longest('[itemprop="articleBody"], #articletxt, .article-body, .article_body, .article_view, .article-content, .entry-content, .post-content')
    || longest('article, main') || read(document.body);
  return text.replace(/\\n{3,}/g, '\\n\\n').slice(0, 40000);
})()
"""

func webAddress(_ text: String) -> URL? {
    guard text.utf8.count <= 8192, let url = URL(string: text), let host = url.host, !host.isEmpty,
          url.user == nil, url.password == nil, url.scheme == "https" || url.scheme == "http" else { return nil }
    return url
}

/// 설치한 Slap 앱을 여는 전용 주소(web+slap:share?url=…). FeedEx 화면이 공유할 기사를 실어 보낸다.
/// 이 형식으로 시작하는 주소만 받고, 공백·제어 문자가 있거나 아주 긴 주소는 받지 않는다.
func slapAddress(_ text: String) -> URL? {
    guard text.utf8.count <= 8192, text.hasPrefix("web+slap:share?"),
          !text.unicodeScalars.contains(where: { CharacterSet.whitespacesAndNewlines.contains($0) || CharacterSet.controlCharacters.contains($0) }),
          let url = URL(string: text), url.scheme == "web+slap" else { return nil }
    return url
}

private func number(_ value: Any?) -> CGFloat? {
    if let value = value as? NSNumber { return CGFloat(truncating: value) }
    return nil
}

// 원문은 별도 웹뷰라 키가 feedex 화면까지 전파되지 않는다. 원문과 분리된 실행 공간에서 실제 읽기 단축키만 넘긴다.
private let articleShortcutKeys = ["ArrowUp", "ArrowDown", "Escape", "m", "s", "r", "h", "a", "q", "w", "c", "o"]
private let articleShortcutScript = ###"""
(() => {
  const keys = new Set(\###(articleShortcutKeys));
  window.addEventListener('keydown', event => {
    if (!event.isTrusted || event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    if (event.composedPath().some(node => node instanceof HTMLElement &&
        (node.isContentEditable || node.matches('input, textarea, select, [role="textbox"]')))) return;
    const letter = /^Key([A-Z])$/.exec(event.code)?.[1];
    const key = /^[a-z]$/i.test(event.key) ? event.key.toLowerCase() : letter?.toLowerCase() || event.key;
    if (!keys.has(key)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    window.webkit.messageHandlers.feedexArticleShortcut.postMessage(key);
  }, true);
})();
"""###

/// CoinDesk 원문 페이지에서 최상단 헤더 위에 생기는 비어 있는 광고 배너 여백을 접는다.
private let coinDeskTopGapScript = ###"""
(() => {
  if (!/(?:^|\.)coindesk\.com$/i.test(location.hostname)) return;
  const collapse = (el) => {
    el.style.setProperty('display', 'none', 'important');
    el.style.setProperty('height', '0px', 'important');
    el.style.setProperty('min-height', '0px', 'important');
  };
  const isBlankOrAd = (el) => {
    if (!el || el.nodeType !== 1) return false;
    if (el.matches('header, nav, main, article, footer, h1, form, input, button')) return false;
    if (el.querySelector('header, nav, main, article, h1, form, input, button, a[href="/"]')) return false;
    const text = (el.innerText ?? el.textContent ?? '').replace(/\b(?:advertisement|sponsored|ad|ads)\b/gi, '').trim();
    if (text) return false;
    return el.getBoundingClientRect().height >= 40;
  };
  const run = () => {
    const header = Array.from(document.querySelectorAll('header, [role="banner"]')).find((el) => {
      if (el.closest('article, main')) return false;
      return el.getBoundingClientRect().height > 0;
    });
    if (!header) return;
    let cur = header;
    while (cur && cur !== document.body) {
      let prev = cur.previousElementSibling;
      while (prev) {
        if (isBlankOrAd(prev)) collapse(prev);
        prev = prev.previousElementSibling;
      }
      cur = cur.parentElement;
    }
    const anchor = header.querySelector('nav, a[href="/"], button');
    if (anchor) {
      let inner = anchor;
      while (inner && inner !== header) {
        let prev = inner.previousElementSibling;
        while (prev) {
          if (isBlankOrAd(prev)) collapse(prev);
          prev = prev.previousElementSibling;
        }
        inner = inner.parentElement;
      }
    }
    if (header.getBoundingClientRect().top + window.scrollY > 40) {
      let node = header;
      while (node && node.nodeType === 1) {
        const style = getComputedStyle(node);
        if (parseFloat(style.marginTop) >= 40) node.style.setProperty('margin-top', '0px', 'important');
        if (parseFloat(style.paddingTop) >= 40) node.style.setProperty('padding-top', '0px', 'important');
        if (node === document.documentElement) break;
        node = node.parentElement;
      }
    }
  };
  let timer = 0, done = false;
  const watch = () => {
    if (!done && document.documentElement) observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style'] });
  };
  const observer = new MutationObserver(() => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(update, 80);
  });
  // 스크립트가 직접 바꾼 style은 감시하지 않는다. 감시하면 자기 변경에 다시 깨어나 10초 동안 80ms마다 돈다.
  const update = () => {
    timer = 0;
    observer.disconnect();
    try { run(); } finally { observer.takeRecords(); watch(); }
  };
  update();
  window.addEventListener('load', update, { once: true });
  setTimeout(() => { done = true; observer.disconnect(); if (timer) clearTimeout(timer); }, 10000);
})();
"""###

@MainActor
final class FeedExWindow: NSWindowController, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler, WKScriptMessageHandlerWithReply, ASWebAuthenticationPresentationContextProviding, PageFinding {
    let home: URL
    private let notifications: NativeNotifications
    private let app: WKWebView
    private let article: WKWebView
    let pageFindBar = PageFindBar()
    var searchablePage: WKWebView { article.isHidden ? app : article }
    private let spinner = NSProgressIndicator()
    private var shownArticle: URL?
    /// 화면이 마지막으로 보낸 '기사 새로고침' 표시. 같은 주소에서 이 값이 바뀌면 원문 화면을 다시 불러온다.
    private var articleReload: Double = 0
    private var articleLoad: WKNavigation?
    private var articleReady = false
    private var wantsArticle = false
    private var revealTimer: Timer?
    private var userZoom: CGFloat = 1
    private var appScale = AppScale.restored(UserDefaults.standard.object(forKey: AppScale.preferenceKey) as? Double)
    private var articleRect: CGRect?
    private var signIn: ASWebAuthenticationSession?
    private let debug: DebugTools?
    var onCheckForUpdates: (() -> Void)?
    var onLanguageChanged: (() -> Void)?
    var onPopup: ((WKWebViewConfiguration) -> ReaderWindow?)?

    init(home: URL, notifications: NativeNotifications) {
        self.home = home
        self.notifications = notifications
        let store = WKWebsiteDataStore.default()
        let appConfiguration = WKWebViewConfiguration()
        appConfiguration.websiteDataStore = store
        let articleConfiguration = WKWebViewConfiguration()
        articleConfiguration.websiteDataStore = store
        articleConfiguration.userContentController.addUserScript(WKUserScript(source: coinDeskTopGapScript, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
        app = WKWebView(frame: .zero, configuration: appConfiguration)
        article = WKWebView(frame: .zero, configuration: articleConfiguration)
        debug = DebugTools.fromEnvironment()
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1320, height: 880),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered, defer: false
        )
        super.init(window: window)
        window.title = "feedex"
        window.minSize = NSSize(width: 420, height: 480)
        window.isReleasedWhenClosed = false
        window.delegate = self
        if !window.setFrameUsingName("FeedExMain") { window.center() }
        window.setFrameAutosaveName("FeedExMain")

        app.configuration.userContentController.add(WeakMessages(self), name: "feedex")
        app.configuration.userContentController.addScriptMessageHandler(WeakNotificationMessages(self), contentWorld: .page, name: "feedexNotifications")
        let shortcutWorld = WKContentWorld.world(name: "FeedEx Article Shortcuts")
        let articleScripts = article.configuration.userContentController
        articleScripts.add(WeakMessages(self), contentWorld: shortcutWorld, name: "feedexArticleShortcut")
        articleScripts.addUserScript(WKUserScript(source: articleShortcutScript, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: shortcutWorld))
        app.navigationDelegate = self
        app.uiDelegate = self
        article.navigationDelegate = self
        article.uiDelegate = self
        article.isHidden = true
        spinner.style = .spinning
        spinner.controlSize = .regular
        spinner.isDisplayedWhenStopped = false

        let content = FlippedView()
        app.autoresizingMask = [.width, .height]
        content.addSubview(app)
        content.addSubview(article)
        content.addSubview(spinner)
        content.addSubview(pageFindBar)
        pageFindBar.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            pageFindBar.topAnchor.constraint(equalTo: content.topAnchor, constant: 8),
            pageFindBar.trailingAnchor.constraint(equalTo: content.trailingAnchor, constant: -8),
            pageFindBar.leadingAnchor.constraint(greaterThanOrEqualTo: content.leadingAnchor, constant: 8),
        ])
        window.contentView = content
        app.frame = content.bounds
        app.pageZoom = CGFloat(appScale)
        installScaleScript()
        app.load(URLRequest(url: home))
    }

    required init?(coder: NSCoder) { fatalError("init(coder:)") }

    /// 새로고침과 재실행 때도 같은 배율을 초기 화면부터 적용한다.
    private func installScaleScript() {
        let scripts = app.configuration.userContentController
        scripts.removeAllUserScripts()
        // 앱이 지원하는 기능도 함께 알린다. 화면은 이 표시가 있을 때만 새 메시지(openSlap)를 보낸다.
        // 앱 버전도 알린다. 화면은 사이트의 최신 버전과 비교해 새 버전이 있으면 업데이트 버튼을 띄운다.
        let version = (Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "").filter { $0.isNumber || $0 == "." }
        scripts.addUserScript(WKUserScript(source: "window.feedexAppScale = \(appScale); window.feedexAppFeatures = ['openSlap', 'reloadArticle', 'articleText']; window.feedexAppVersion = '\(version)';", injectionTime: .atDocumentStart, forMainFrameOnly: true))
    }

    func changeAppScale(_ action: String) {
        guard let next = AppScale.changed(appScale, action: action) else { return }
        appScale = next
        UserDefaults.standard.set(next, forKey: AppScale.preferenceKey)
        app.pageZoom = CGFloat(next)
        installScaleScript()
        if let rect = articleRect { article.frame = AppScale.frame(rect, scale: next) }
        if articleReady { fit() }
        updateArticle()
        // 배율이 바뀌면 환경설정의 상태와 원문 화면 자리도 갱신한다.
        app.evaluateJavaScript("window.feedexAppScale = \(next); window.dispatchEvent(new Event('feedex-app-scale')); window.dispatchEvent(new Event('resize'));")
    }

    func reloadApp() { app.reload() }
    func selectLibraryTab(_ number: Int) {
        app.evaluateJavaScript("window.dispatchEvent(new KeyboardEvent('keydown', { key: '\(number)', code: 'Digit\(number)', metaKey: true, cancelable: true }))")
    }
    func articleBack() { if !article.isHidden { article.goBack() } }
    func articleForward() { if !article.isHidden { article.goForward() } }

    // MARK: FeedEx 화면이 보내는 메시지

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        if message.name == "feedexArticleShortcut" {
            guard message.webView === article, message.frameInfo.isMainFrame, !article.isHidden,
                  window?.isKeyWindow == true, sameOrigin(app.url, home),
                  let key = message.body as? String, articleShortcutKeys.contains(key) else { return }
            app.evaluateJavaScript("window.dispatchEvent(new KeyboardEvent('keydown', { key: '\(key)', cancelable: true }))")
            return
        }
        // FeedEx 화면의 맨 위 문서가 보낸 것만 받는다. 프레임 안의 다른 사이트는 이 통로를 쓰지 못한다.
        guard message.webView === app, message.frameInfo.isMainFrame,
              sameOrigin(message.frameInfo.request.url, home),
              let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
        debug?.log(body)
        switch type {
        case "article": place(body)
        case "articleText": sendArticleText(body)
        case "signIn": startSignIn()
        case "checkForUpdates": onCheckForUpdates?()
        case "language":
            if let value = body["preference"] as? String, NativeLanguage.setPreference(value) { onLanguageChanged?() }
        case "appScale":
            if let action = body["action"] as? String { changeAppScale(action) }
        case "openExternal":
            if let text = body["url"] as? String, let url = webAddress(text) { NSWorkspace.shared.open(url) }
        case "openSlap":
            // 이 맥에 web+slap 주소를 받는 앱(Chrome·Edge가 설치한 Slap)이 있으면 그것을, 없으면 Slap 웹을 기본 브라우저로 연다.
            if let text = body["url"] as? String, let url = slapAddress(text), NSWorkspace.shared.urlForApplication(toOpen: url) != nil {
                NSWorkspace.shared.open(url)
            } else if let text = body["fallback"] as? String, let url = webAddress(text) {
                NSWorkspace.shared.open(url)
            }
        default: break
        }
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
        guard message.webView === app, message.frameInfo.isMainFrame,
              sameOrigin(message.frameInfo.request.url, home), let body = message.body as? [String: Any] else {
            replyHandler(nil, NativeLanguage.text("feedex 화면에서만 알림을 사용할 수 있습니다.", "Notifications are only available on the feedex screen.")); return
        }
        notifications.handle(body, reply: replyHandler)
    }

    func notificationOpened() {
        app.evaluateJavaScript("window.dispatchEvent(new Event('feedex-open-notification'));")
    }

    func windowDidBecomeKey(_ notification: Notification) {
        app.evaluateJavaScript("window.dispatchEvent(new Event('feedex-notification-permission'));")
    }

    /// 웹 보기 자리에 원문 화면을 놓는다. 새 글은 다 불러오거나 4초가 지난 뒤에 보여 준다.
    private func place(_ body: [String: Any]) {
        guard let text = body["url"] as? String, let url = webAddress(text) else {
            wantsArticle = false
            updateArticle()
            return
        }
        let reload = number(body["reload"]).map(Double.init) ?? 0
        if url != shownArticle {
            shownArticle = url
            articleReload = reload
            articleReady = false
            articleLoad = article.load(URLRequest(url: url))
            revealTimer?.invalidate()
            revealTimer = Timer.scheduledTimer(withTimeInterval: 4, repeats: false) { [weak self] _ in
                MainActor.assumeIsolated { self?.reveal() }
            }
        } else if reload > 0, reload != articleReload {
            // 보던 화면은 그대로 둔 채 다시 불러온다. 다 불러오면 폭을 다시 맞춘다.
            articleReload = reload
            articleLoad = article.reload()
        }
        var refit = false
        if let rect = body["rect"] as? [String: Any], let x = number(rect["x"]), let y = number(rect["y"]),
           let width = number(rect["width"]), let height = number(rect["height"]) {
            let rect = NSRect(x: x, y: y, width: max(0, width), height: max(0, height))
            let scaled = AppScale.frame(rect, scale: appScale)
            articleRect = rect
            refit = abs(article.frame.width - scaled.width) > 1
            article.frame = scaled
        }
        if let zoom = number(body["zoom"]), zoom >= 0.25, zoom <= 3, zoom != userZoom { userZoom = zoom; refit = true }
        wantsArticle = !((body["hidden"] as? Bool) ?? false)
        updateArticle()
        if refit && articleReady { fit() }
    }

    /// 요약에 쓰도록 원문 화면의 본문 글자를 feedex 화면에 돌려준다.
    /// 지금 띄운 글이고 같은 사이트에 머물러 있을 때만 읽는다. 사이트 스크립트가 바꾸지 못하게 따로 떨어진 영역에서 읽는다.
    private func sendArticleText(_ body: [String: Any]) {
        guard let id = body["id"] as? String, id.count <= 64 else { return }
        let reply: (String) -> Void = { [weak self] text in
            self?.app.callAsyncJavaScript("window.feedexArticleText && window.feedexArticleText(id, text)",
                                          arguments: ["id": id, "text": text], in: nil, in: .page, completionHandler: nil)
        }
        guard let text = body["url"] as? String, let url = webAddress(text), url == shownArticle, articleReady,
              siteHost(article.url) == siteHost(url) else { reply(""); return }
        article.evaluateJavaScript(articleTextScript, in: nil, in: .defaultClient) { result in
            if case .success(let value) = result, let text = value as? String { reply(text) } else { reply("") }
        }
    }

    private func siteHost(_ url: URL?) -> String? {
        guard let host = url?.host?.lowercased() else { return nil }
        return host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
    }

    /// 폭이 고정된 사이트가 자리보다 넓으면 한눈에 들어오게 줄인다. 웹 보기의 프레임과 같은 방식이다.
    private func fit(then done: (() -> Void)? = nil) {
        article.pageZoom = userZoom
        article.evaluateJavaScript("[document.documentElement.scrollWidth, window.innerWidth]") { [weak self] result, _ in
            guard let self else { return }
            if let values = result as? [NSNumber], values.count == 2 {
                let content = CGFloat(truncating: values[0]), viewport = CGFloat(truncating: values[1])
                if content > viewport + 2, content > 0 { self.article.pageZoom = max(0.3, self.userZoom * viewport / content) }
            }
            done?()
        }
    }

    private func reveal() {
        revealTimer?.invalidate()
        revealTimer = nil
        articleReady = true
        updateArticle()
    }

    private func updateArticle() {
        article.isHidden = !(wantsArticle && articleReady)
        pageFindBar.follow(searchablePage)
        let loading = wantsArticle && !articleReady
        spinner.sizeToFit()
        spinner.frame.origin = NSPoint(x: article.frame.midX - spinner.frame.width / 2, y: article.frame.midY - spinner.frame.height / 2)
        if loading { spinner.startAnimation(nil) } else { spinner.stopAnimation(nil) }
        debug?.snapshotSoon(app: app, article: article.isHidden ? nil : article)
    }

    // MARK: 이동

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { decisionHandler(.cancel); return }
        // FeedEx 화면 자체는 FeedEx에 머문다. 다른 사이트로 가는 링크는 기본 브라우저에서 연다.
        if webView === app, action.targetFrame?.isMainFrame == true, !sameOrigin(url, home), url.scheme != "about" {
            if let external = webAddress(url.absoluteString) { NSWorkspace.shared.open(external) }
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        pageFindBar.didLoad(webView)
        if webView === article, navigation === articleLoad { fit { [weak self] in self?.reveal() } }
        if webView === app { debug?.runScript(in: app) }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if webView === article, navigation === articleLoad { reveal() }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        if webView === article, navigation === articleLoad { reveal() }
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        // FeedEx에서 새 창으로 여는 링크(원문 새 탭 등)는 기본 브라우저로 보낸다.
        if webView === app {
            if let url = action.request.url, let external = webAddress(url.absoluteString) { NSWorkspace.shared.open(external) }
            return nil
        }
        // 원문 사이트가 연 로그인 창은 같은 저장소를 쓰는 작은 창으로 연다.
        guard let popup = onPopup?(configuration) else { return nil }
        popup.showWindow(nil)
        popup.window?.makeKeyAndOrderFront(nil)
        return popup.browser
    }

    // MARK: FeedEx 로그인

    /// 구글은 앱 안 웹 화면의 로그인을 막으므로 시스템 로그인 창(Safari)에서 FeedEx에 로그인한다.
    /// 그 창이 넘겨준 일회용 코드는 이 창에서 시작한 로그인으로만 받는다. 다른 곳에서 온 코드로 남의 계정에
    /// 로그인되지 않게 하려는 것이다.
    private func startSignIn() {
        guard signIn == nil else { return }
        var parts = URLComponents(url: home, resolvingAgainstBaseURL: false)
        parts?.path = "/"
        parts?.queryItems = [URLQueryItem(name: "native-sign-in", value: "1")]
        guard let url = parts?.url else { return }
        let session = ASWebAuthenticationSession(url: url, callbackURLScheme: "feedex-reader") { [weak self] callback, _ in
            DispatchQueue.main.async { self?.finishSignIn(callback) }
        }
        session.presentationContextProvider = self
        session.prefersEphemeralWebBrowserSession = false
        signIn = session
        if !session.start() { signIn = nil }
    }

    private func finishSignIn(_ callback: URL?) {
        signIn = nil
        guard let callback, callback.scheme == "feedex-reader", callback.host == "signed-in",
              let code = URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "code" })?.value,
              code.range(of: "^sfeed_code_[0-9a-f]{64}$", options: .regularExpression) != nil else { return }
        app.evaluateJavaScript("window.feedexNativeSignedIn && window.feedexNativeSignedIn('\(code)')")
        window?.makeKeyAndOrderFront(nil)
    }

    nonisolated func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        MainActor.assumeIsolated { window ?? ASPresentationAnchor() }
    }
}

/// 개발할 때만 쓰는 도구. FEEDEX_DEBUG_DIR을 주고 실행하면 받은 메시지를 기록하고, 창 모습을 그림으로 남기고,
/// 그 폴더의 run.js를 FeedEx 화면에서 실행한다. 일반 실행에서는 만들어지지 않는다.
@MainActor
final class DebugTools {
    private let folder: URL
    private var snapshotTimer: Timer?

    static func fromEnvironment() -> DebugTools? {
        guard let path = ProcessInfo.processInfo.environment["FEEDEX_DEBUG_DIR"], !path.isEmpty else { return nil }
        let folder = URL(fileURLWithPath: path, isDirectory: true)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return DebugTools(folder: folder)
    }

    private init(folder: URL) { self.folder = folder }

    func log(_ body: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: body, options: [.sortedKeys]),
              var line = String(data: data, encoding: .utf8) else { return }
        line += "\n"
        let file = folder.appendingPathComponent("messages.log")
        if let handle = try? FileHandle(forWritingTo: file) {
            handle.seekToEndOfFile()
            handle.write(Data(line.utf8))
            try? handle.close()
        } else {
            try? Data(line.utf8).write(to: file)
        }
    }

    func runScript(in app: WKWebView) {
        let file = folder.appendingPathComponent("run.js")
        guard let script = try? String(contentsOf: file, encoding: .utf8) else { return }
        app.evaluateJavaScript(script)
    }

    /// 화면이 자리 잡을 때까지 잠깐 기다렸다가 FeedEx 화면과 원문 화면을 합친 그림을 남긴다.
    func snapshotSoon(app: WKWebView, article: WKWebView?) {
        snapshotTimer?.invalidate()
        snapshotTimer = Timer.scheduledTimer(withTimeInterval: 1.5, repeats: false) { [weak self] _ in
            MainActor.assumeIsolated { self?.snapshot(app: app, article: article) }
        }
    }

    func snapshot(app: WKWebView, article: WKWebView?) {
        app.takeSnapshot(with: nil) { base, _ in
            guard let base else { return }
            let finish = { (overlay: NSImage?) in
                let size = app.bounds.size
                let image = NSImage(size: size)
                image.lockFocusFlipped(true)
                base.draw(in: NSRect(origin: .zero, size: size), from: .zero, operation: .copy, fraction: 1, respectFlipped: true, hints: nil)
                if let overlay, let article {
                    overlay.draw(in: article.frame, from: .zero, operation: .copy, fraction: 1, respectFlipped: true, hints: nil)
                }
                image.unlockFocus()
                guard let tiff = image.tiffRepresentation, let bitmap = NSBitmapImageRep(data: tiff),
                      let png = bitmap.representation(using: .png, properties: [:]) else { return }
                try? png.write(to: self.folder.appendingPathComponent("window.png"))
            }
            if let article { article.takeSnapshot(with: nil) { overlay, _ in finish(overlay) } } else { finish(nil) }
        }
    }
}
