use crate::input_permission::{panel_origin, recheck_input_access, InputPermission};
use block2::RcBlock;
use core_foundation::{base::TCFType, dictionary::CFDictionary, number::CFNumber};
use core_graphics::{geometry::CGRect, window::*};
use objc2::{
    define_class, msg_send, rc::Retained, runtime::ProtocolObject, AnyThread, MainThreadMarker,
    MainThreadOnly,
};
use objc2_app_kit::{
    NSBackingStoreType, NSBezelStyle, NSButton, NSCellImagePosition, NSColor, NSCursor,
    NSDragOperation, NSDraggingContext, NSDraggingItem, NSDraggingSession, NSDraggingSource,
    NSEvent, NSFloatingWindowLevel, NSFont, NSPanel, NSScreen, NSTextField,
    NSWindowCollectionBehavior, NSWindowStyleMask, NSWorkspace,
};
use objc2_foundation::{
    ns_string, NSArray, NSBundle, NSObjectProtocol, NSPoint, NSRect, NSSize, NSString, NSTimer,
};
use std::cell::{Cell, RefCell};
use std::time::{Duration, Instant};

define_class!(
    #[unsafe(super(NSButton))]
    #[name = "SnoopPermissionDragButton"]
    #[thread_kind = MainThreadOnly]
    struct DragButton;

    unsafe impl NSObjectProtocol for DragButton {}

    unsafe impl NSDraggingSource for DragButton {
        #[unsafe(method(draggingSession:sourceOperationMaskForDraggingContext:))]
        fn operations(&self, _: &NSDraggingSession, context: NSDraggingContext) -> NSDragOperation {
            if context == NSDraggingContext::OutsideApplication {
                NSDragOperation::Copy | NSDragOperation::Generic
            } else {
                NSDragOperation::None
            }
        }
    }

    impl DragButton {
        #[unsafe(method(acceptsFirstMouse:))]
        fn accepts_first_mouse(&self, _: Option<&NSEvent>) -> bool {
            true
        }

        #[unsafe(method(resetCursorRects))]
        fn reset_cursor_rects(&self) {
            self.addCursorRect_cursor(self.bounds(), &NSCursor::openHandCursor());
        }

        #[unsafe(method(mouseDown:))]
        fn mouse_down(&self, event: &NSEvent) {
            let Some(icon) = self.image() else { return };
            let url = NSBundle::mainBundle().bundleURL();
            let item = NSDraggingItem::initWithPasteboardWriter(
                NSDraggingItem::alloc(), ProtocolObject::from_ref(&*url),
            );
            let point = self.convertPoint_fromView(event.locationInWindow(), None);
            let frame = rect(point.x - 18., point.y - 18., 36., 36.);
            unsafe { item.setDraggingFrame_contents(frame, Some(&icon)) };
            self.beginDraggingSessionWithItems_event_source(
                &NSArray::from_slice(&[&*item]), event, ProtocolObject::from_ref(self),
            );
        }
    }
);

fn rect(left: f64, bottom: f64, width: f64, height: f64) -> NSRect {
    NSRect::new(NSPoint::new(left, bottom), NSSize::new(width, height))
}

pub(crate) fn has_app_bundle() -> bool {
    NSBundle::mainBundle()
        .bundleURL()
        .pathExtension()
        .is_some_and(|extension| &*extension == ns_string!("app"))
}

fn create_panel(mtm: MainThreadMarker, title: &str, hint: &str) -> Retained<NSPanel> {
    let panel = NSPanel::initWithContentRect_styleMask_backing_defer(
        NSPanel::alloc(mtm),
        rect(0., 0., 420., 116.),
        NSWindowStyleMask::Titled
            | NSWindowStyleMask::Closable
            | NSWindowStyleMask::NonactivatingPanel,
        NSBackingStoreType::Buffered,
        false,
    );
    unsafe { panel.setReleasedWhenClosed(false) };
    panel.setTitle(&NSString::from_str(title));
    panel.setFloatingPanel(true);
    panel.setLevel(NSFloatingWindowLevel);
    panel.setHidesOnDeactivate(false);
    panel.setExcludedFromWindowsMenu(true);
    panel.setCollectionBehavior(
        NSWindowCollectionBehavior::CanJoinAllSpaces
            | NSWindowCollectionBehavior::FullScreenAuxiliary,
    );
    let Some(content) = panel.contentView() else {
        return panel;
    };
    let button: Retained<DragButton> =
        unsafe { msg_send![DragButton::alloc(mtm), initWithFrame: rect(12., 56., 396., 52.)] };
    button.setBezelStyle(NSBezelStyle::FlexiblePush);
    button.setFont(Some(&NSFont::boldSystemFontOfSize(14.)));
    button.setTitle(ns_string!("Snoop"));
    if let Some(path) = NSBundle::mainBundle().bundleURL().path() {
        let icon = NSWorkspace::sharedWorkspace().iconForFile(&path);
        icon.setSize(NSSize::new(36., 36.));
        button.setImage(Some(&icon));
        button.setImagePosition(NSCellImagePosition::ImageLeft);
    }
    content.addSubview(&button);
    let label = NSTextField::wrappingLabelWithString(&NSString::from_str(hint), mtm);
    label.setFont(Some(&NSFont::systemFontOfSize(12.)));
    label.setTextColor(Some(&NSColor::secondaryLabelColor()));
    label.setFrame(rect(16., 5., 388., 46.));
    content.addSubview(&label);
    panel
}

fn settings_bounds(pid: i32) -> Option<CGRect> {
    let windows = copy_window_info(
        kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements,
        0,
    )?;
    windows.iter().find_map(|entry| unsafe {
        let window: CFDictionary = CFDictionary::wrap_under_get_rule((*entry).cast());
        let number = |key: core_foundation::string::CFStringRef| {
            CFNumber::wrap_under_get_rule((*window.find(key.cast())?).cast()).to_i32()
        };
        if number(kCGWindowOwnerPID) != Some(pid) || number(kCGWindowLayer) != Some(0) {
            return None;
        }
        let bounds =
            CFDictionary::wrap_under_get_rule((*window.find(kCGWindowBounds.cast())?).cast());
        CGRect::from_dict_representation(&bounds)
            .filter(|frame| frame.size.width >= 480. && frame.size.height >= 320.)
    })
}

fn position(panel: &NSPanel, pid: i32, mtm: MainThreadMarker) {
    let screens = NSScreen::screens(mtm);
    let Some(primary) = screens.firstObject() else {
        return;
    };
    let Some(bounds) = settings_bounds(pid) else {
        if !panel.isVisible() {
            panel.center();
        }
        return;
    };
    let bottom = primary.frame().size.height - bounds.origin.y - bounds.size.height;
    let center = NSPoint::new(
        bounds.origin.x + bounds.size.width / 2.,
        bottom + bounds.size.height / 2.,
    );
    let screen = screens
        .iter()
        .find(|screen| {
            let frame = screen.frame();
            (frame.origin.x..frame.origin.x + frame.size.width).contains(&center.x)
                && (frame.origin.y..frame.origin.y + frame.size.height).contains(&center.y)
        })
        .unwrap_or(primary);
    let visible = screen.visibleFrame();
    let size = panel.frame().size;
    let (left, low) = panel_origin(
        (bounds.origin.x + bounds.size.width, bottom),
        (
            visible.origin.x,
            visible.origin.y,
            visible.size.width,
            visible.size.height,
        ),
        (size.width, size.height),
    );
    let origin = NSPoint::new(left, low);
    if panel.frame().origin != origin {
        panel.setFrameOrigin(origin);
    }
}

struct Guide {
    panel: Retained<NSPanel>,
    timer: Retained<NSTimer>,
}

impl Drop for Guide {
    fn drop(&mut self) {
        self.timer.invalidate();
        self.panel.orderOut(None);
    }
}

thread_local! {
    static ACTIVE: RefCell<Option<Guide>> = const { RefCell::new(None) };
}

pub(crate) fn show(permission: InputPermission, title: &str, hint: &str) {
    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    ACTIVE.take();
    let panel = create_panel(mtm, title, hint);
    let window = panel.clone();
    let started = Instant::now();
    let last_active = Cell::new(started);
    let shown = Cell::new(false);
    let was_granted = Cell::new(permission.granted());
    let tick = RcBlock::new(move |_| {
        let granted = permission.granted();
        let newly_granted = !was_granted.replace(granted) && granted;
        if newly_granted {
            recheck_input_access();
        }
        if newly_granted
            || (shown.get() && !window.isVisible())
            || started.elapsed() > Duration::from_secs(300)
        {
            ACTIVE.take();
            return;
        }
        let settings = NSWorkspace::sharedWorkspace()
            .frontmostApplication()
            .filter(|app| {
                app.bundleIdentifier()
                    .is_some_and(|id| &*id == ns_string!("com.apple.systempreferences"))
            });
        if let Some(settings) = settings {
            last_active.set(Instant::now());
            position(&window, settings.processIdentifier(), mtm);
            if !shown.replace(true) {
                window.orderFrontRegardless();
            }
        } else if last_active.get().elapsed() > Duration::from_secs(15) {
            ACTIVE.take();
        } else if shown.replace(false) {
            window.orderOut(None);
        }
    });
    let timer = unsafe { NSTimer::scheduledTimerWithTimeInterval_repeats_block(0.4, true, &tick) };
    ACTIVE.set(Some(Guide { panel, timer }));
}
