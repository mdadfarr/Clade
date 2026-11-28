// D1, the native half of the artifact sandbox (Mac-only: WKWebView). Two locks on the artifact's own
// webview, set before its first real page loads:
//   1. a content rule list that blocks every load except the artifact scheme, data:, blob: and about:
//      (the same job as today's request filter plus offline mode, below the page's CSP)
//   2. a UI delegate that answers every permission request "no" at once: camera, microphone, location,
//      popups, file pickers, alert/confirm/prompt. Nothing is left waiting.
// Meant to move into the app as is.
use block2::{DynBlock, RcBlock};
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, Bool, NSObject};
use objc2::{define_class, msg_send, AllocAnyThread, MainThreadMarker};
use objc2_foundation::{NSError, NSString, NSURL, NSURLRequest};
use objc2_web_kit::{WKContentRuleList, WKContentRuleListStore, WKWebView};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;

/// How often each kind of request was refused (for the test report).
pub static DENIED: Mutex<Vec<(&'static str, usize)>> = Mutex::new(Vec::new());
static RULES_ADDED: AtomicUsize = AtomicUsize::new(0);
/// How many of WebKit's media switches were turned off (2 expected).
pub static MEDIA_OFF: AtomicUsize = AtomicUsize::new(0);

fn denied(kind: &'static str) {
    let mut d = DENIED.lock().unwrap();
    match d.iter_mut().find(|(k, _)| *k == kind) {
        Some((_, n)) => *n += 1,
        None => d.push((kind, 1)),
    }
}

pub fn rules_added() -> usize {
    RULES_ADDED.load(Ordering::Relaxed)
}

/// Every load is blocked, then the artifact's own scheme and inline data are let through again.
const RULES: &str = r#"[
  {"trigger": {"url-filter": ".*"}, "action": {"type": "block"}},
  {"trigger": {"url-filter": "^clade-artifact:"}, "action": {"type": "ignore-previous-rules"}},
  {"trigger": {"url-filter": "^data:"}, "action": {"type": "ignore-previous-rules"}},
  {"trigger": {"url-filter": "^blob:"}, "action": {"type": "ignore-previous-rules"}},
  {"trigger": {"url-filter": "^about:"}, "action": {"type": "ignore-previous-rules"}}
]"#;

const DENY: isize = 2; // WKPermissionDecisionDeny

define_class!(
    // Answers for the artifact's webview. WebKit asks with respondsToSelector:, so only these exist.
    #[unsafe(super(NSObject))]
    #[name = "CladeArtifactDenyAll"]
    struct DenyAll;

    impl DenyAll {
        // camera, microphone
        #[unsafe(method(webView:requestMediaCapturePermissionForOrigin:initiatedByFrame:type:decisionHandler:))]
        fn media(&self, _w: &AnyObject, _o: &AnyObject, _f: &AnyObject, _t: isize, decide: &DynBlock<dyn Fn(isize)>) {
            denied("camera/microphone");
            decide.call((DENY,));
        }
        // location (WebKit's own delegate calls for it; not in the public header)
        #[unsafe(method(_webView:requestGeolocationPermissionForOrigin:initiatedByFrame:decisionHandler:))]
        fn geo(&self, _w: &AnyObject, _o: &AnyObject, _f: &AnyObject, decide: &DynBlock<dyn Fn(isize)>) {
            denied("location");
            decide.call((DENY,));
        }
        #[unsafe(method(_webView:requestGeolocationPermissionForFrame:decisionHandler:))]
        fn geo_old(&self, _w: &AnyObject, _f: &AnyObject, decide: &DynBlock<dyn Fn(Bool)>) {
            denied("location");
            decide.call((Bool::NO,));
        }
        // window.open and target=_blank: no new view
        #[unsafe(method(webView:createWebViewWithConfiguration:forNavigationAction:windowFeatures:))]
        fn popup(&self, _w: &AnyObject, _c: &AnyObject, _a: &AnyObject, _f: &AnyObject) -> *mut AnyObject {
            denied("popup");
            std::ptr::null_mut()
        }
        // <input type=file>: nothing picked
        #[unsafe(method(webView:runOpenPanelWithParameters:initiatedByFrame:completionHandler:))]
        fn open_panel(&self, _w: &AnyObject, _p: &AnyObject, _f: &AnyObject, done: &DynBlock<dyn Fn(*mut AnyObject)>) {
            denied("file picker");
            done.call((std::ptr::null_mut(),));
        }
        // alert / confirm / prompt: no dialog, answered at once
        #[unsafe(method(webView:runJavaScriptAlertPanelWithMessage:initiatedByFrame:completionHandler:))]
        fn alert(&self, _w: &AnyObject, _m: &AnyObject, _f: &AnyObject, done: &DynBlock<dyn Fn()>) {
            denied("alert");
            done.call(());
        }
        #[unsafe(method(webView:runJavaScriptConfirmPanelWithMessage:initiatedByFrame:completionHandler:))]
        fn confirm(&self, _w: &AnyObject, _m: &AnyObject, _f: &AnyObject, done: &DynBlock<dyn Fn(Bool)>) {
            denied("confirm");
            done.call((Bool::NO,));
        }
        #[unsafe(method(webView:runJavaScriptTextInputPanelWithPrompt:defaultText:initiatedByFrame:completionHandler:))]
        fn prompt(&self, _w: &AnyObject, _m: &AnyObject, _d: &AnyObject, _f: &AnyObject, done: &DynBlock<dyn Fn(*mut AnyObject)>) {
            denied("prompt");
            done.call((std::ptr::null_mut(),));
        }
    }
);

// The delegate is held weakly by the webview: keep one alive for the life of the app.
static DELEGATE: Mutex<Option<usize>> = Mutex::new(None);

/// Puts both locks on `wk`, then loads `url`. Main thread only (inside with_webview).
pub unsafe fn lock_then_load(wk: *mut std::ffi::c_void, url: String) {
    let mtm = MainThreadMarker::new().expect("main thread");
    let wk: Retained<WKWebView> = Retained::retain(wk as *mut WKWebView).expect("webview");

    // Camera and microphone: WebKit checks with the system before it asks the delegate, and that check
    // never answers for this app. So the artifact view has no media devices at all (WebKit's own
    // preference switches; internal, so each is only used if this WebKit has it).
    let config: Retained<AnyObject> = msg_send![&*wk, configuration];
    let prefs: Retained<AnyObject> = msg_send![&*config, preferences];
    let off = |sel: objc2::runtime::Sel| -> bool {
        let has: Bool = msg_send![&*prefs, respondsToSelector: sel];
        if has.as_bool() {
            let _: () = msg_send![&*prefs, performSelector: sel, withObject: std::ptr::null::<AnyObject>()];
        }
        has.as_bool()
    };
    MEDIA_OFF.store(off(objc2::sel!(_setMediaDevicesEnabled:)) as usize + off(objc2::sel!(_setMediaStreamEnabled:)) as usize, Ordering::Relaxed);

    let delegate: Retained<DenyAll> = msg_send![DenyAll::alloc(), init];
    let _: () = msg_send![&*wk, setUIDelegate: &*delegate];
    *DELEGATE.lock().unwrap() = Some(Retained::into_raw(delegate) as usize);

    let store = WKContentRuleListStore::defaultStore(mtm).expect("rule list store");
    let wk2 = wk.clone();
    let done = RcBlock::new(move |list: *mut WKContentRuleList, err: *mut NSError| {
        if let Some(list) = list.as_ref() {
            wk2.configuration().userContentController().addContentRuleList(list);
            RULES_ADDED.fetch_add(1, Ordering::Relaxed);
            let u = NSURL::URLWithString(&NSString::from_str(&url)).expect("url");
            wk2.loadRequest(&NSURLRequest::requestWithURL(&u));
        } else {
            // No rule list, no artifact: the view stays blank.
            let e = err.as_ref().map(|e| e.localizedDescription().to_string()).unwrap_or_default();
            eprintln!("artifact rule list did not compile: {e}");
        }
    });
    store.compileContentRuleListForIdentifier_encodedContentRuleList_completionHandler(Some(&NSString::from_str("clade-artifact-block-all")), Some(&NSString::from_str(RULES)), Some(&done));
}

/// WebKit's content process for a webview (internal property; the test checks processes are separate).
pub unsafe fn process_id(wk: *mut std::ffi::c_void) -> i32 {
    msg_send![&*(wk as *mut AnyObject), _webProcessIdentifier]
}

/// The page title (the test's host page writes its results there; the artifact view can call nothing).
pub unsafe fn title(wk: *mut std::ffi::c_void) -> String {
    let t: Option<Retained<NSString>> = msg_send![&*(wk as *mut AnyObject), title];
    t.map(|t| t.to_string()).unwrap_or_default()
}
