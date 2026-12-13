package ai.minepilot.app;

import android.animation.ObjectAnimator;
import android.content.Context;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.provider.Settings;
import android.view.View;
import android.view.animation.DecelerateInterpolator;
import android.widget.TextView;

/** Shared MinePilot visual tokens, 2.5D beveled surfaces, status badges and animation helpers. */
public final class MinePilotTheme {
    public static final int BACKGROUND = 0xff090d14;
    public static final int SURFACE = 0xff131b29;
    public static final int SURFACE_ELEVATED = 0xff1a2538;
    public static final int SURFACE_DEEP = 0xff0e1522;
    public static final int ACCENT = 0xff65e4ad;
    public static final int CYAN = 0xff5fd4ff;
    public static final int TEXT_PRIMARY = 0xffeef4ff;
    public static final int TEXT_SECONDARY = 0xffadb9cd;
    public static final int BORDER = 0xff2b384e;
    public static final int BORDER_HIGHLIGHT = 0xff3b526e;
    public static final int WARNING = 0xffffc07a;
    public static final int DANGER = 0xffff6f7d;

    private static final DecelerateInterpolator DECELERATE = new DecelerateInterpolator(1.8f);

    private MinePilotTheme() {}

    public static int dp(Context context, int value) {
        return (int) (context.getResources().getDisplayMetrics().density * value + 0.5f);
    }

    public static GradientDrawable surface(Context context, int color, int radiusDp) {
        GradientDrawable drawable = new GradientDrawable();
        drawable.setColor(color);
        drawable.setCornerRadius(dp(context, radiusDp));
        drawable.setStroke(dp(context, 1), BORDER);
        return drawable;
    }

    /** 2.5D beveled card surface with subtle top-to-bottom depth gradient and specular rim. */
    public static GradientDrawable bevelSurface(
            Context context, int topColor, int bottomColor, int strokeColor, int radiusDp) {
        GradientDrawable drawable = new GradientDrawable(
                GradientDrawable.Orientation.TOP_BOTTOM,
                new int[]{topColor, bottomColor});
        drawable.setCornerRadius(dp(context, radiusDp));
        drawable.setStroke(dp(context, 1), strokeColor);
        return drawable;
    }

    /** Compact status pill background with translucent accent tint and crisp border. */
    public static GradientDrawable badgeBackground(Context context, int accentColor) {
        int fill = (accentColor & 0x00ffffff) | 0x22000000;
        int stroke = (accentColor & 0x00ffffff) | 0x66000000;
        GradientDrawable drawable = new GradientDrawable();
        drawable.setColor(fill);
        drawable.setCornerRadius(dp(context, 99));
        drawable.setStroke(dp(context, 1), stroke);
        return drawable;
    }

    /** Creates a compact status badge pill (e.g. LIVE, EXPERIMENTAL, PREVIEW ONLY, BLOCKED). */
    public static TextView badge(Context context, String label, int accentColor) {
        TextView view = new TextView(context);
        view.setText(label);
        view.setTextSize(10);
        view.setTextColor(accentColor);
        view.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        view.setLetterSpacing(0.06f);
        view.setPadding(dp(context, 9), dp(context, 4), dp(context, 9), dp(context, 4));
        view.setBackground(badgeBackground(context, accentColor));
        return view;
    }

    /** Returns true when system animator duration scale allows motion. */
    public static boolean animationsEnabled(Context context) {
        try {
            float scale = Settings.Global.getFloat(
                    context.getContentResolver(), Settings.Global.ANIMATOR_DURATION_SCALE, 1f);
            return scale > 0f;
        } catch (RuntimeException ignored) {
            return true;
        }
    }

    /** Smooth staggered entrance animation for cards without blocking immediate interaction. */
    public static void animateEntrance(View view, int index) {
        if (view == null || !animationsEnabled(view.getContext())) return;
        int clamped = Math.min(8, Math.max(0, index));
        view.setAlpha(0f);
        view.setTranslationY(dp(view.getContext(), 12));
        view.animate()
                .alpha(1f)
                .translationY(0f)
                .setDuration(240)
                .setStartDelay(clamped * 28L)
                .setInterpolator(DECELERATE)
                .start();
    }

    /** Gently pulses an active alert or live beacon without altering layout geometry. */
    public static ObjectAnimator startPulse(View view, float minAlpha, float maxAlpha, long durationMs) {
        if (view == null || !animationsEnabled(view.getContext())) return null;
        ObjectAnimator animator = ObjectAnimator.ofFloat(view, View.ALPHA, maxAlpha, minAlpha, maxAlpha);
        animator.setDuration(durationMs);
        animator.setRepeatCount(ObjectAnimator.INFINITE);
        animator.setInterpolator(DECELERATE);
        animator.start();
        return animator;
    }
}
