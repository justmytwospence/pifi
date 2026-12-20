import { ArrowLeft, ChevronLeft } from "lucide-react";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Link } from "react-router";
import { useHideBottomNav, usePrimaryAction, useSwipeBack } from "../../app/chrome";
import { useFrame } from "../../app/stack/StackHost";
import { backLinkClick, useBackTo } from "../../app/useBackTo";
import { useBreakpoint } from "../../app/useBreakpoint";
import { cn } from "../../lib/cn";
import { shell } from "../../native/native";
import { Button } from "./Button";
import { IconButton } from "./IconButton";
import { Menu, type MenuProps } from "./Menu";
import { useNativeScreen } from "./nativeScreen";

export interface ScreenAction {
  id: string;
  label: string;
  icon?: ReactNode;
  /** SF Symbol name for the app's toolbar. */
  symbol?: string;
  onPress?: () => void;
  menu?: MenuProps["items"];
  badge?: boolean | number;
  disabled?: boolean;
  testId?: string;
  ariaExpanded?: boolean;
  ariaControls?: string;
  /** Rendered instead of an icon button (an existing control); always drawn in the page. */
  node?: ReactNode;
}

export interface ScreenPrimaryAction {
  label: string;
  icon: ReactNode;
  symbol?: string;
  onPress?: () => void;
  menu?: MenuProps["items"];
  disabled?: boolean;
  title?: string;
  testId?: string;
}

export type ScreenBack =
  | { label: string; to: string; text?: string }
  | { label: string; onBack: () => void };

export interface ScreenProps {
  title: ReactNode;
  /** Plain text of the title: the collapsed bar title of a large-title screen and the app's nav bar. */
  titleText?: string;
  subtitle?: ReactNode;
  /** Plain text of the subtitle for the app's nav bar. */
  subtitleText?: string;
  /** Wide layouts only: a line under the title. */
  description?: ReactNode;
  largeTitle?: boolean;
  back?: ScreenBack | null;
  actions?: ScreenAction[];
  primaryAction?: ScreenPrimaryAction | null;
  search?: { field: ReactNode; onCancel: () => void; cancelTestId?: string } | null;
  subheader?: ReactNode;
  bottomBar?: ReactNode;
  tabBar?: "auto" | "hidden";
  /** "screen": Screen scrolls the children. "content": the children own the scroller and render <ScreenTop /> first inside it. */
  scroll?: "screen" | "content";
  testId?: string;
  className?: string;
  children: ReactNode;
}

interface TopContext {
  title: ReactNode;
  largeTitle: boolean;
  subheader: ReactNode;
  setLargeShown: (shown: boolean) => void;
}

const ScreenTopContext = createContext<TopContext | null>(null);

/** Same label, state and handlers: a stable primary action, whatever the caller recreates. */
function useStablePrimary(action: ScreenPrimaryAction | null | undefined) {
  const latest = useRef(action);
  latest.current = action;
  const key = action
    ? JSON.stringify([
        action.label,
        action.disabled,
        action.title,
        action.testId,
        action.symbol,
        !!action.menu,
      ])
    : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: rebuilt only when what it shows changes
  return useMemo<ScreenPrimaryAction | null>(() => {
    const a = latest.current;
    if (!a) return null;
    return {
      ...a,
      onPress: a.onPress ? () => latest.current?.onPress?.() : undefined,
      get menu() {
        return latest.current?.menu;
      },
    };
  }, [key]);
}

function Badge({ badge }: { badge?: boolean | number }) {
  if (!badge) return null;
  return typeof badge === "number" ? (
    <span
      aria-hidden
      className="absolute -top-0.5 -right-0.5 inline-flex min-w-4 items-center justify-center rounded-full bg-danger px-1 text-caption font-bold text-danger-fg"
    >
      {badge}
    </span>
  ) : (
    <span aria-hidden className="absolute top-1.5 right-1.5 size-2 rounded-full bg-accent" />
  );
}

function ActionControl({ action, variant }: { action: ScreenAction; variant: "glass" | "ghost" }) {
  if (action.node) return <>{action.node}</>;
  const cls = cn(variant === "ghost" && "pifi-nav-btn text-text", "relative");
  if (action.menu) {
    return (
      <Menu
        label={action.label}
        items={action.menu}
        trigger={(p) => (
          <span className="relative inline-flex">
            <IconButton
              {...p}
              data-testid={action.testId}
              label={action.label}
              variant={variant}
              disabled={action.disabled}
              className={cls}
              icon={action.icon}
            />
            <Badge badge={action.badge} />
          </span>
        )}
      />
    );
  }
  return (
    <span className="relative inline-flex">
      <IconButton
        data-testid={action.testId}
        label={action.label}
        variant={variant}
        disabled={action.disabled}
        aria-expanded={action.ariaExpanded}
        aria-controls={action.ariaControls}
        onClick={action.onPress}
        className={cls}
        icon={action.icon}
      />
      <Badge badge={action.badge} />
    </span>
  );
}

function PrimaryNavButton({ action }: { action: ScreenPrimaryAction }) {
  const cls =
    "tap inline-flex size-control shrink-0 items-center justify-center rounded-full bg-accent text-accent-fg disabled:opacity-55";
  if (action.menu) {
    return (
      <Menu
        label={action.label}
        items={action.menu}
        trigger={(p) => (
          <button
            {...p}
            type="button"
            aria-label={action.label}
            title={action.title ?? action.label}
            data-testid={action.testId}
            disabled={action.disabled}
            className={cls}
          >
            {action.icon}
          </button>
        )}
      />
    );
  }
  return (
    <button
      type="button"
      aria-label={action.label}
      title={action.title ?? action.label}
      data-testid={action.testId}
      disabled={action.disabled}
      onClick={action.onPress}
      className={cls}
    >
      {action.icon}
    </button>
  );
}

function BackControl({ back, phone }: { back: ScreenBack; phone: boolean }) {
  const to = "to" in back ? back.to : "/";
  const goBack = useBackTo(to);
  useSwipeBack("onBack" in back ? back.onBack : null);
  const icon = phone ? (
    <ChevronLeft aria-hidden className="size-6" />
  ) : (
    <ArrowLeft aria-hidden className="size-4" />
  );
  const cls = phone
    ? "pifi-glass pifi-nav-btn tap"
    : "tap inline-flex items-center gap-1 text-sm text-muted hover:text-text";
  if ("to" in back) {
    return (
      <Link
        to={back.to}
        onClick={backLinkClick(goBack)}
        aria-label={back.label}
        title={back.label}
        className={cls}
      >
        {icon}
        {!phone && <span>{back.text ?? back.label}</span>}
      </Link>
    );
  }
  return phone ? (
    <button
      type="button"
      aria-label={back.label}
      title={back.label}
      onClick={back.onBack}
      className={cls}
    >
      {icon}
    </button>
  ) : (
    <IconButton label={back.label} icon={icon} onClick={back.onBack} />
  );
}

function NavTrailing({
  actions,
  primary,
}: {
  actions: ScreenAction[];
  primary: ScreenPrimaryAction | null;
}) {
  const nodes = actions.filter((a) => a.node);
  const icons = actions.filter((a) => !a.node);
  return (
    <div className="flex min-w-0 items-center justify-end gap-2 justify-self-end">
      {nodes.map((a) => (
        <ActionControl key={a.id} action={a} variant="glass" />
      ))}
      {icons.length > 1 ? (
        <span className="pifi-nav-group pifi-glass">
          {icons.map((a) => (
            <ActionControl key={a.id} action={a} variant="ghost" />
          ))}
        </span>
      ) : (
        icons.map((a) => <ActionControl key={a.id} action={a} variant="glass" />)
      )}
      {primary && <PrimaryNavButton action={primary} />}
    </div>
  );
}

/**
 * A screen: its title, back, actions, primary action and search, declared once and drawn for the
 * width (docs/platforms.md). On a phone it is a nav bar over a scroller, with a large title on a
 * tab's root and the primary action beside the tab bar; wide it is the page header layouts have
 * always had; in the native app the app draws the bars from what it declares.
 */
export function Screen(props: ScreenProps) {
  const phone = useBreakpoint() === "mobile";
  if (shell() === "native") return <NativeScreen {...props} />;
  return phone ? <PhoneScreen {...props} /> : <WideScreen {...props} />;
}

function PhoneScreen({
  title,
  titleText,
  subtitle,
  largeTitle = false,
  back,
  actions = [],
  primaryAction,
  search,
  subheader,
  bottomBar,
  tabBar = "auto",
  scroll = "screen",
  testId,
  className,
  children,
}: ScreenProps) {
  const { top } = useFrame();
  const primary = useStablePrimary(primaryAction);
  usePrimaryAction(primary, top && tabBar !== "hidden");
  useHideBottomNav(top && tabBar === "hidden");
  const [largeShown, setLargeShown] = useState(true);
  const barTitle = titleText ?? (typeof title === "string" ? title : "");
  const topCtx = useMemo<TopContext>(
    () => ({ title, largeTitle, subheader, setLargeShown }),
    [title, largeTitle, subheader],
  );
  return (
    <ScreenTopContext.Provider value={topCtx}>
      <section
        data-screen
        data-testid={testId}
        className={cn("absolute inset-0 flex min-w-0 flex-col bg-bg", className)}
      >
        <header className="pifi-nav">
          <div className="pifi-nav-row">
            <>
              <div className="flex min-w-0 justify-self-start">
                {back && <BackControl back={back} phone />}
              </div>
              <div className="min-w-0 max-w-[60vw] text-center">
                {largeTitle ? (
                  <div
                    aria-hidden
                    className={cn(
                      "truncate text-title transition-opacity duration-150",
                      largeShown ? "opacity-0" : "opacity-100",
                    )}
                  >
                    {barTitle}
                  </div>
                ) : (
                  <>
                    <h1 className="truncate text-title">{title}</h1>
                    {subtitle && (
                      <div className="flex min-w-0 items-center justify-center gap-1 truncate text-footnote text-muted">
                        {subtitle}
                      </div>
                    )}
                  </>
                )}
              </div>
              <NavTrailing actions={actions} primary={tabBar === "hidden" ? primary : null} />
            </>
          </div>
          {/* As on iOS, an open search sits under the bar, which keeps its buttons. */}
          {search && (
            <div className="flex min-w-0 items-center gap-1 px-screen pb-2">
              {search.field}
              <button
                type="button"
                data-testid={search.cancelTestId}
                onClick={search.onCancel}
                className="tap shrink-0 px-2 text-callout font-medium text-accent"
              >
                Cancel
              </button>
            </div>
          )}
        </header>
        {!largeTitle && subheader && <div className="shrink-0">{subheader}</div>}
        {scroll === "screen" ? (
          <div
            data-screen-scroll
            data-scroll-root
            className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain pb-[var(--shell-bottom,0px)] [mask-image:linear-gradient(to_bottom,transparent,black_12px)]"
          >
            <ScreenTop />
            {children}
          </div>
        ) : (
          <div className="relative min-h-0 flex-1">{children}</div>
        )}
        {bottomBar && <div className="shrink-0 safe-pb">{bottomBar}</div>}
      </section>
    </ScreenTopContext.Provider>
  );
}

/**
 * The top of a large-title screen's scroller: the large title, which hands over to the bar title
 * as it scrolls away, then the screen's subheader, pinned. Screens whose children own the
 * scroller (`scroll="content"`) render it first inside it.
 */
export function ScreenTop() {
  const ctx = useContext(ScreenTopContext);
  const sentinel = useRef<HTMLDivElement>(null);
  const setShown = ctx?.setLargeShown;
  const large = !!ctx?.largeTitle;
  useEffect(() => {
    const el = sentinel.current;
    if (!large || !el || !setShown || typeof IntersectionObserver === "undefined") return;
    const root = el.closest("[data-screen-scroll]");
    const io = new IntersectionObserver(([entry]) => setShown(!!entry?.isIntersecting), {
      root,
    });
    io.observe(el);
    return () => io.disconnect();
  }, [large, setShown]);
  if (!ctx?.largeTitle) return null;
  return (
    <>
      <div className="pifi-large-title">
        <h1 className="min-w-0 flex-1 truncate">{ctx.title}</h1>
      </div>
      <div ref={sentinel} aria-hidden className="h-px" />
      {ctx.subheader && <div className="sticky top-0 z-10 bg-bg">{ctx.subheader}</div>}
    </>
  );
}

function WideScreen({
  title,
  description,
  back,
  actions = [],
  primaryAction,
  search,
  subheader,
  bottomBar,
  testId,
  className,
  children,
}: ScreenProps) {
  return (
    <div data-testid={testId} className={cn("flex min-h-full min-w-0 flex-col", className)}>
      <header className="flex min-w-0 flex-wrap items-center gap-3 px-4 pt-4 md:px-6">
        {back && (
          <div className={cn("flex", "to" in back && "basis-full")}>
            <BackControl back={back} phone={false} />
          </div>
        )}
        <div className="min-w-0 flex-1">
          <h1 className="text-lg font-semibold">{title}</h1>
          {description && <p className="text-sm text-muted">{description}</p>}
        </div>
        {search && (
          <div className="flex min-w-0 items-center gap-1">
            {search.field}
            <Button
              variant="ghost"
              size="sm"
              data-testid={search.cancelTestId}
              onClick={search.onCancel}
            >
              Cancel
            </Button>
          </div>
        )}
        {actions.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            {actions.map((a) => (
              <ActionControl key={a.id} action={a} variant="ghost" />
            ))}
          </div>
        )}
        {primaryAction &&
          (primaryAction.menu ? (
            <Menu
              label={primaryAction.label}
              items={primaryAction.menu}
              trigger={(p) => (
                <Button
                  {...p}
                  variant="primary"
                  icon={primaryAction.icon}
                  data-testid={primaryAction.testId}
                  disabled={primaryAction.disabled}
                >
                  {primaryAction.label}
                </Button>
              )}
            />
          ) : (
            <Button
              variant="primary"
              icon={primaryAction.icon}
              data-testid={primaryAction.testId}
              disabled={primaryAction.disabled}
              title={primaryAction.title}
              onClick={primaryAction.onPress}
            >
              {primaryAction.label}
            </Button>
          ))}
      </header>
      {subheader && <div className="px-4 md:px-6">{subheader}</div>}
      {children}
      {bottomBar}
    </div>
  );
}

/** In the native app: the bars are the app's; the page draws its body and tells the app the rest. */
function NativeScreen(props: ScreenProps) {
  useNativeScreen(props);
  const {
    search,
    actions = [],
    subheader,
    bottomBar,
    scroll = "screen",
    testId,
    className,
    children,
  } = props;
  const nodes = actions.filter((a) => a.node);
  return (
    <section
      data-screen
      data-testid={testId}
      className={cn("absolute inset-0 flex min-w-0 flex-col bg-bg", className)}
    >
      {search && (
        <div className="flex shrink-0 items-center gap-1 px-screen py-2">
          {search.field}
          <button
            type="button"
            data-testid={search.cancelTestId}
            onClick={search.onCancel}
            className="tap shrink-0 px-2 text-callout font-medium text-accent"
          >
            Cancel
          </button>
        </div>
      )}
      {nodes.length > 0 && (
        <div className="flex shrink-0 flex-wrap gap-2 px-screen py-2">
          {nodes.map((a) => (
            <span key={a.id}>{a.node}</span>
          ))}
        </div>
      )}
      {subheader && <div className="shrink-0">{subheader}</div>}
      {scroll === "screen" ? (
        <div
          data-screen-scroll
          data-scroll-root
          className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain"
        >
          {children}
        </div>
      ) : (
        <div className="relative min-h-0 flex-1">{children}</div>
      )}
      {bottomBar && <div className="shrink-0 safe-pb">{bottomBar}</div>}
    </section>
  );
}
