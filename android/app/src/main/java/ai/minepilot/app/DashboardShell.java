package ai.minepilot.app;

import android.animation.ObjectAnimator;
import android.app.AlertDialog;
import android.content.Context;
import android.content.res.ColorStateList;
import android.graphics.Typeface;
import android.graphics.drawable.RippleDrawable;
import android.os.Build;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets.Type;
import android.widget.Button;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

/**
 * Shared 2D/2.5D Tactical Pilot Shell: branded header, live connection beacon,
 * scrollable screen body, pinned Emergency STOP bar, status banner and bottom dock.
 */
public final class DashboardShell extends LinearLayout {
    public interface NavigationListener { void onNavigate(String page); }

    private final LinearLayout content;
    private final TextView status;
    private final TextView liveBeacon;
    private final Button pinnedStop;
    private ObjectAnimator beaconPulse;
    private Runnable stopHandler;

    public DashboardShell(Context context, String selectedTab, NavigationListener navigation) {
        super(context);
        setOrientation(VERTICAL);
        setBackgroundColor(MinePilotTheme.BACKGROUND);
        setPadding(dp(16), dp(10), dp(16), dp(10));
        if (Build.VERSION.SDK_INT >= 30) {
            setOnApplyWindowInsetsListener((view, insets) -> {
                android.graphics.Insets bars = insets.getInsets(Type.systemBars() | Type.displayCutout());
                view.setPadding(dp(16) + bars.left, dp(10) + bars.top,
                        dp(16) + bars.right, dp(10) + bars.bottom);
                return insets;
            });
        }

        LinearLayout heading = new LinearLayout(context);
        heading.setGravity(Gravity.CENTER_VERTICAL);
        ImageView mark = new ImageView(context);
        mark.setImageResource(R.drawable.minepilot_icon_foreground);
        mark.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        heading.addView(mark, new LayoutParams(dp(44), dp(44)));

        LinearLayout brandStack = new LinearLayout(context);
        brandStack.setOrientation(VERTICAL);
        brandStack.setPadding(dp(8), 0, 0, 0);
        TextView brand = label("MinePilot", 22, MinePilotTheme.TEXT_PRIMARY, true);
        brandStack.addView(brand);
        TextView tagline = label("3D · 2.5D · 2D  BEDROCK PILOT", 9,
                MinePilotTheme.CYAN, true);
        tagline.setLetterSpacing(.12f);
        brandStack.addView(tagline);
        heading.addView(brandStack, new LayoutParams(-2, -2));

        heading.addView(new View(context), new LayoutParams(0, -2, 1f));

        liveBeacon = label("●  STANDBY", 10, MinePilotTheme.TEXT_SECONDARY, true);
        liveBeacon.setGravity(Gravity.CENTER);
        liveBeacon.setPadding(dp(11), dp(7), dp(11), dp(7));
        liveBeacon.setBackground(MinePilotTheme.badgeBackground(context, MinePilotTheme.TEXT_SECONDARY));
        liveBeacon.setContentDescription("MinePilot connection status");
        heading.addView(liveBeacon, new LayoutParams(-2, -2));
        addView(heading, new LayoutParams(-1, dp(56)));

        TextView contextLabel = label(contextTitle(selectedTab), 10.5f, MinePilotTheme.TEXT_SECONDARY, true);
        contextLabel.setLetterSpacing(.08f);
        contextLabel.setPadding(dp(2), 0, 0, dp(6));
        addView(contextLabel, new LayoutParams(-1, -2));

        ScrollView scroll = new ScrollView(context);
        scroll.setFillViewport(true);
        scroll.setVerticalScrollBarEnabled(false);
        content = new LinearLayout(context);
        content.setOrientation(VERTICAL);
        content.setPadding(0, dp(4), 0, dp(16));
        scroll.addView(content);
        addView(scroll, new LayoutParams(-1, 0, 1f));

        status = label("", 13, MinePilotTheme.TEXT_PRIMARY, false);
        status.setPadding(dp(12), dp(9), dp(12), dp(9));
        status.setBackground(MinePilotTheme.bevelSurface(
                context, MinePilotTheme.SURFACE_ELEVATED, MinePilotTheme.SURFACE,
                MinePilotTheme.CYAN, 10));
        status.setVisibility(GONE);
        LayoutParams statusParams = new LayoutParams(-1, -2);
        statusParams.topMargin = dp(6);
        addView(status, statusParams);

        pinnedStop = new Button(context);
        pinnedStop.setText("EMERGENCY STOP  ·  HALT BOT MOVEMENT");
        pinnedStop.setAllCaps(false);
        pinnedStop.setTextSize(12);
        pinnedStop.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        pinnedStop.setTextColor(MinePilotTheme.TEXT_PRIMARY);
        pinnedStop.setMinimumHeight(dp(44));
        pinnedStop.setPadding(dp(12), dp(6), dp(12), dp(6));
        pinnedStop.setBackground(new RippleDrawable(
                ColorStateList.valueOf(0x44ff6f7d),
                MinePilotTheme.bevelSurface(context, 0xff62202d, 0xff3d121c,
                        MinePilotTheme.DANGER, 12), null));
        pinnedStop.setVisibility(GONE);
        pinnedStop.setOnClickListener(v -> {
            if (stopHandler != null) stopHandler.run();
        });
        LayoutParams stopParams = new LayoutParams(-1, dp(44));
        stopParams.topMargin = dp(6);
        addView(pinnedStop, stopParams);

        LinearLayout nav = new LinearLayout(context);
        nav.setPadding(dp(5), dp(6), dp(5), dp(6));
        nav.setBackground(MinePilotTheme.bevelSurface(
                context, MinePilotTheme.SURFACE_ELEVATED, MinePilotTheme.SURFACE_DEEP,
                MinePilotTheme.BORDER_HIGHLIGHT, 18));
        // Five primary destinations keeps the bottom bar usable on small phones.
        // Activity, Settings and Diagnostics remain one tap away in More.
        String[] pages = {"World", "Manual", "Xbox", "Skills", "More"};
        for (String page : pages) {
            boolean selected = page.equals(selectedTab) ||
                    ("More".equals(page) && ("Logs".equals(selectedTab)
                            || "Settings".equals(selectedTab) || "Diagnostics".equals(selectedTab)));
            String title = switch (page) {
                case "World" -> "Pilot";
                case "Manual" -> "Control";
                case "Xbox" -> "Friends";
                case "Skills" -> "Skills";
                case "More" -> "More";
                default -> page;
            };
            Button item = new Button(context);
            item.setText(title);
            item.setAllCaps(false);
            item.setTextSize(10.5f);
            item.setMinHeight(dp(48));
            item.setPadding(dp(2), 0, dp(2), 0);
            item.setTextColor(selected ? MinePilotTheme.BACKGROUND : MinePilotTheme.TEXT_SECONDARY);
            item.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
            item.setSelected(selected);
            item.setBackground(new RippleDrawable(ColorStateList.valueOf(0x2673dab6),
                    selected
                            ? MinePilotTheme.bevelSurface(context, 0xff7df2be, MinePilotTheme.ACCENT,
                                    MinePilotTheme.ACCENT, 12)
                            : MinePilotTheme.surface(context, MinePilotTheme.SURFACE, 12),
                    null));
            LayoutParams params = new LayoutParams(0, dp(48), 1f);
            params.setMargins(dp(3), 0, dp(3), 0);
            nav.addView(item, params);
            item.setOnClickListener(view -> {
                if (!"More".equals(page)) {
                    navigation.onNavigate(page);
                    return;
                }
                new AlertDialog.Builder(context)
                        .setTitle("More MinePilot tools")
                        .setItems(new String[]{"Activity log", "Settings", "Diagnostics"},
                                (dialog, which) -> navigation.onNavigate(
                                        which == 0 ? "Logs" : which == 1 ? "Settings" : "Diagnostics"))
                        .show();
            });
        }
        LayoutParams navParams = new LayoutParams(-1, -2);
        navParams.topMargin = dp(8);
        addView(nav, navParams);
    }

    public LinearLayout content() { return content; }
    public TextView status() { return status; }

    /** Updates the header beacon and pinned Emergency STOP bar from live session state. */
    public void updateSessionControls(String phase, boolean stopVisible, Runnable onStop) {
        this.stopHandler = onStop;
        if ("spawned".equals(phase)) {
            liveBeacon.setText("●  LIVE WORLD");
            liveBeacon.setTextColor(MinePilotTheme.ACCENT);
            liveBeacon.setBackground(MinePilotTheme.badgeBackground(getContext(), MinePilotTheme.ACCENT));
            if (beaconPulse == null) {
                beaconPulse = MinePilotTheme.startPulse(liveBeacon, 0.68f, 1f, 1600);
            }
        } else if ("connecting".equals(phase)) {
            liveBeacon.setText("●  CONNECTING");
            liveBeacon.setTextColor(MinePilotTheme.CYAN);
            liveBeacon.setBackground(MinePilotTheme.badgeBackground(getContext(), MinePilotTheme.CYAN));
            if (beaconPulse == null) {
                beaconPulse = MinePilotTheme.startPulse(liveBeacon, 0.55f, 1f, 950);
            }
        } else {
            if (beaconPulse != null) {
                beaconPulse.cancel();
                beaconPulse = null;
                liveBeacon.setAlpha(1f);
            }
            liveBeacon.setText("●  STANDBY");
            liveBeacon.setTextColor(MinePilotTheme.TEXT_SECONDARY);
            liveBeacon.setBackground(MinePilotTheme.badgeBackground(getContext(), MinePilotTheme.TEXT_SECONDARY));
        }

        int targetVisibility = stopVisible ? VISIBLE : GONE;
        if (pinnedStop.getVisibility() != targetVisibility) {
            pinnedStop.setVisibility(targetVisibility);
            if (stopVisible && MinePilotTheme.animationsEnabled(getContext())) {
                pinnedStop.setAlpha(0f);
                pinnedStop.animate().alpha(1f).setDuration(180).start();
            }
        }
    }

    @Override protected void onDetachedFromWindow() {
        if (beaconPulse != null) {
            beaconPulse.cancel();
            beaconPulse = null;
        }
        super.onDetachedFromWindow();
    }

    private TextView label(String value, float size, int color, boolean bold) {
        TextView text = new TextView(getContext());
        text.setText(value);
        text.setTextSize(size);
        text.setTextColor(color);
        if (bold) text.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        return text;
    }

    private String contextTitle(String selectedTab) {
        return switch (selectedTab) {
            case "Manual" -> "CONTROL DECK  /  DIRECT 2.5D INPUT";
            case "Xbox" -> "SOCIAL  /  FRIEND WORLDS";
            case "Skills" -> "CAPABILITY LIBRARY  /  VERIFIED ACTIONS";
            case "Logs" -> "ACTIVITY  /  SERVER-EVIDENCED EVENTS";
            case "Settings", "Diagnostics" -> "SYSTEM  /  ACCOUNT + RUNTIME HEALTH";
            default -> "PILOT DECK  /  3D VOXEL · 2.5D RADAR · 2D HUD";
        };
    }

    private int dp(int value) { return MinePilotTheme.dp(getContext(), value); }
}
