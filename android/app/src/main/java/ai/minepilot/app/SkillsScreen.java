package ai.minepilot.app;

import android.content.Context;
import android.content.res.ColorStateList;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.Map;

/** Dedicated 2.5D renderer for the bot capability/skills screen and 183 ODYSSEY previews. */
public final class SkillsScreen {
    public interface WorkflowActions {
        void onStartRequested(String skillId);
        void onStopRequested();
        void onResourceGatherRequested(String skillId);
    }

    private SkillsScreen() {}

    public static void render(Context context, LinearLayout body, WorkflowActions actions) {
        int animIdx = 0;
        hero(context, body, "CAPABILITY REGISTRY", "Skills & Workflows",
                "Connected Bedrock capabilities with shared observations, confirmation gates and four bounded missions. Unverified skills stay explicitly labeled.");
        if (actions != null) {
            Button stop = styledButton(context, "EMERGENCY STOP ACTIVE SKILL MISSION",
                    0xff5e1f2c, 0xff3a121b, MinePilotTheme.DANGER, MinePilotTheme.TEXT_PRIMARY);
            stop.setOnClickListener(view -> actions.onStopRequested());
            LinearLayout.LayoutParams stopParams = new LinearLayout.LayoutParams(-1, -2);
            stopParams.bottomMargin = dp(context, 12);
            body.addView(stop, stopParams);
            MinePilotTheme.animateEntrance(stop, animIdx++);
        }

        section(context, body, "Level 1 foundational observations");
        skill(context, body, "Inspect block above", "LEVEL 1 · READ-ONLY", MinePilotTheme.ACCENT,
                "Reads the already-observed block directly above a supplied position. Unknown block states are rejected.", animIdx++);
        skill(context, body, "Inspect nearby blocks", "LEVEL 1 · READ-ONLY", MinePilotTheme.ACCENT,
                "Scans a bounded area of decoded terrain and reports known blocks only. Unobserved cells are omitted, never guessed.", animIdx++);
        skill(context, body, "Find a safe standing position", "LEVEL 1 · READ-ONLY", MinePilotTheme.ACCENT,
                "Finds the nearest known walkable candidate from decoded collision data. It does not move the bot.", animIdx++);
        skill(context, body, "Count logs in inventory", "LEVEL 1 · READ-ONLY", MinePilotTheme.ACCENT,
                "Counts server-observed logs, wood, stems and hyphae from a fresh inventory snapshot.", animIdx++);
        skill(context, body, "Count planks in inventory", "LEVEL 1 · READ-ONLY", MinePilotTheme.ACCENT,
                "Counts server-observed plank items from a fresh inventory snapshot.", animIdx++);

        section(context, body, "Level 2 implementation");
        skill(context, body, "Vitals and survival safety", "LEVEL 2 · TEST REQUIRED", MinePilotTheme.WARNING,
                "Tracks survival signals and applies safety holds before autonomous movement. Automatic eating and combat remain unavailable.", animIdx++);
        skill(context, body, "Player following and Return Home", "LEVEL 2 · TEST REQUIRED", MinePilotTheme.WARNING,
                "Continuously reevaluates the selected player or home route, holds safely when observations are stale, and replans from verified surroundings.", animIdx++);
        skill(context, body, "World and entity awareness", "LEVEL 2 · TEST REQUIRED", MinePilotTheme.WARNING,
                "Uses primary, secondary and tertiary analysis from a shared entity snapshot, excludes stale observations, and keeps unknown terrain unknown.", animIdx++);
        skill(context, body, "Terrain and 3D navigation", "LEVEL 2 · TEST REQUIRED", MinePilotTheme.WARNING,
                "Uses bounded 3D pathfinding, route continuity checks and a wider hazard buffer. Complex parkour and multi-block jumps are not supported.", animIdx++);
        skill(context, body, "Automated jump and sprint", "LEVEL 2 · TEST REQUIRED", MinePilotTheme.WARNING,
                "Uses short jump pulses for verified one-block climbs and sprint pulses only on sufficiently long, straight, flat, verified routes.", animIdx++);
        skill(context, body, "Manual movement priority", "LEVEL 2 · TEST REQUIRED", MinePilotTheme.WARNING,
                "Manual input preempts autonomous movement. Autonomy relinquishes control without cancelling the user's manual hold.", animIdx++);

        section(context, body, "Connected autonomous missions");
        workflowSkill(context, body, actions, "guardian_companion", "Guardian companion mission",
                "Runs the existing survival patrol, escorts the already-selected player, then returns to the marked home. Stops if any stage is not server-verified.");
        workflowSkill(context, body, actions, "scout_and_return", "Safe scout and return",
                "Explores known safe terrain within the current movement budget, then returns to the same-dimension marked home.");
        workflowSkill(context, body, actions, "collect_and_return", "Retrieve resource and return",
                "Retrieves an already-selected observed drop, requires an authoritative inventory increase, then returns home.");
        workflowSkill(context, body, actions, "escort_and_return", "Player escort and return",
                "Follows the already-selected visible player with bounded navigation, then returns home after verified escort completion.");

        section(context, body, "Wood and stone gathering");
        resourceSkill(context, body, actions, "wood_gathering", "Collect wood",
                "Choose a nearby observed log, wood, stem or hyphae block by its integer coordinates. MinePilot breaks one block at a time and only reports collection after the inventory increases. An axe is recommended but not required.");
        resourceSkill(context, body, actions, "stone_gathering", "Collect stone / cobblestone",
                "Choose a nearby observed stone-family block. MinePilot requires a server-confirmed selected pickaxe, then verifies the block change and inventory increase. Ordinary stone normally drops cobblestone; Silk Touch may drop stone.");

        section(context, body, "Wood and stone recipe guide");
        skill(context, body, "Logs → 4 matching planks", "2×2 PLAYER GRID", MinePilotTheme.ACCENT,
                "One log, stem or hyphae gives four planks of its matching wood family.", animIdx++);
        skill(context, body, "2 planks → 4 sticks", "2×2 PLAYER GRID", MinePilotTheme.ACCENT,
                "Place two planks vertically.", animIdx++);
        skill(context, body, "4 planks → crafting table", "2×2 PLAYER GRID", MinePilotTheme.ACCENT,
                "Fill all four slots; any plank types can be mixed.", animIdx++);
        skill(context, body, "Wooden pickaxe", "3×3 CRAFTING TABLE", MinePilotTheme.ACCENT,
                "Top row: 3 planks. Middle and bottom rows: one stick in the centre column.", animIdx++);
        skill(context, body, "Stone pickaxe", "3×3 CRAFTING TABLE", MinePilotTheme.ACCENT,
                "Top row: 3 cobblestone. Middle and bottom rows: one stick in the centre column.", animIdx++);
        skill(context, body, "Furnace", "3×3 CRAFTING TABLE", MinePilotTheme.ACCENT,
                "8 cobblestone in a ring, leaving the centre empty. Smelting automation is not yet enabled.", animIdx++);
        skill(context, body, "Stone from cobblestone", "FURNACE · INFORMATION ONLY", MinePilotTheme.WARNING,
                "Smelt cobblestone with fuel to get stone. MinePilot currently provides the recipe information but does not automate furnace transactions.", animIdx++);

        section(context, body, "Guarded experimental interactions");
        skill(context, body, "Inventory and observed resources", "LEVEL 2 · GATED", MinePilotTheme.WARNING,
                "Requires fresh server inventory and entity observations. Drop retrieval is observation-led and only completes after an authoritative inventory change.", animIdx++);
        skill(context, body, "Mining and crafting", "LEVEL 2 · GATED", MinePilotTheme.WARNING,
                "Mining and the existing 2×2 recipe path are experimental. Crafting-table 3×3, furnace and multi-step workflows still require dedicated executors.", animIdx++);
        workflowSkill(context, body, actions, "open_container", "Open a chest or furnace",
                "Uses Bedrock block-use on a known nearby container block and waits for the authenticated server ContainerOpen event before allowing inventory transfers.");
        workflowSkill(context, body, actions, "transfer_container_items", "Transfer items to or from an open container",
                "Requires a server-open window, fresh full container and player inventory snapshots, server stack IDs, an acknowledged Bedrock stack request, and newer source and destination slot revisions.");
        workflowSkill(context, body, actions, "survival_place_block", "Place one block in survival",
                "Uses the Bedrock item-use transaction. Requires a known air target, a full solid support block, the held block in a fresh server inventory snapshot, and verifies both the placed block and item decrement.");
        workflowSkill(context, body, actions, "eat_food", "Eat one food item",
                "Consumes one allowlisted food from a chosen player inventory slot only when server hunger is below full. Requires a matching stack response, inventory decrement and fresh hunger increase.");

        renderOdysseySkills(context, body, actions);
    }

    /** Renders the complete upstream composition catalogue as native Bedrock previews. */
    private static void renderOdysseySkills(Context context, LinearLayout body, WorkflowActions actions) {
        section(context, body, "ODYSSEY · 183 native Bedrock skill entries");
        body.addView(text(context,
                "All original skill IDs and descriptions are preserved. These cards preview compatibility only; unsupported actions remain blocked until a Bedrock executor and server-verified result exist.",
                13, MinePilotTheme.TEXT_SECONDARY, false));
        JSONObject root;
        try (InputStream stream = context.getAssets().open("odyssey_native_skill_catalog.json");
             BufferedReader reader = new BufferedReader(new InputStreamReader(stream, StandardCharsets.UTF_8))) {
            StringBuilder json = new StringBuilder();
            String line;
            while ((line = reader.readLine()) != null) json.append(line);
            root = new JSONObject(json.toString());
        } catch (Exception error) {
            body.addView(text(context, "ODYSSEY skill catalogue could not be loaded. Reinstall the current app build.",
                    13, MinePilotTheme.WARNING, false));
            return;
        }
        JSONArray skills = root.optJSONArray("skills");
        if (skills == null || skills.length() != 183) {
            body.addView(text(context, "ODYSSEY catalogue validation failed. Expected 183 skill entries.",
                    13, MinePilotTheme.WARNING, false));
            return;
        }
        Map<String, JSONArray> grouped = new LinkedHashMap<>();
        for (int index = 0; index < skills.length(); index++) {
            JSONObject item = skills.optJSONObject(index);
            if (item == null) continue;
            String family = item.optString("family", "other");
            JSONArray familySkills = grouped.get(family);
            if (familySkills == null) {
                familySkills = new JSONArray();
                grouped.put(family, familySkills);
            }
            familySkills.put(item);
        }
        for (Map.Entry<String, JSONArray> entry : grouped.entrySet()) {
            JSONArray familySkills = entry.getValue();
            Button toggle = styledButton(context,
                    entry.getKey().replace('_', ' ').toUpperCase()
                            + " · " + familySkills.length() + " SKILLS · EXPAND",
                    MinePilotTheme.SURFACE_ELEVATED, MinePilotTheme.SURFACE,
                    MinePilotTheme.BORDER_HIGHLIGHT, MinePilotTheme.TEXT_PRIMARY);
            toggle.setTextSize(12);
            LinearLayout.LayoutParams headerParams = new LinearLayout.LayoutParams(-1, -2);
            headerParams.topMargin = dp(context, 4);
            headerParams.bottomMargin = dp(context, 5);
            body.addView(toggle, headerParams);
            LinearLayout cards = new LinearLayout(context);
            cards.setOrientation(LinearLayout.VERTICAL);
            cards.setVisibility(View.GONE);
            toggle.setOnClickListener(view -> {
                boolean opening = cards.getVisibility() != View.VISIBLE;
                cards.setVisibility(opening ? View.VISIBLE : View.GONE);
                toggle.setText(entry.getKey().replace('_', ' ').toUpperCase()
                        + " · " + familySkills.length() + " SKILLS · " + (opening ? "COLLAPSE" : "EXPAND"));
                if (opening && cards.getChildCount() == 0) {
                    for (int i = 0; i < familySkills.length(); i++) {
                        JSONObject item = familySkills.optJSONObject(i);
                        if (item != null) odysseySkillCard(context, cards, actions, item);
                    }
                }
                if (opening && MinePilotTheme.animationsEnabled(context)) {
                    cards.setAlpha(0f);
                    cards.animate().alpha(1f).setDuration(200).start();
                }
            });
            body.addView(cards);
        }
    }

    private static void odysseySkillCard(Context context, LinearLayout body,
            WorkflowActions actions, JSONObject item) {
        LinearLayout panel = cardContainer(context, MinePilotTheme.BORDER);
        panel.addView(MinePilotTheme.badge(context, "PREVIEW ONLY · DEPENDENCY GRAPH", MinePilotTheme.WARNING),
                new LinearLayout.LayoutParams(-2, -2));
        String title = item.optString("title", item.optString("upstreamId", "ODYSSEY skill"));
        TextView heading = text(context, title, 16, MinePilotTheme.TEXT_PRIMARY, true);
        heading.setPadding(0, dp(context, 6), 0, dp(context, 4));
        panel.addView(heading);
        panel.addView(text(context, item.optString("description", ""),
                12, MinePilotTheme.TEXT_SECONDARY, false));
        panel.addView(text(context, item.optString("upstreamId", ""),
                10, MinePilotTheme.CYAN, false));
        JSONArray prerequisites = item.optJSONArray("dependencies");
        JSONArray capabilities = item.optJSONArray("requiredCapabilities");
        String prerequisiteText = prerequisites == null || prerequisites.length() == 0
                ? "No catalogued skill prerequisite"
                : prerequisites.length() + " skill prerequisite(s)";
        String capabilityText = capabilities == null || capabilities.length() == 0
                ? "Capability checks still apply"
                : "Bedrock requirements: " + joinJsonArray(capabilities);
        TextView meta = text(context, prerequisiteText + " · " + capabilityText,
                11, MinePilotTheme.TEXT_SECONDARY, false);
        meta.setPadding(0, dp(context, 4), 0, dp(context, 2));
        panel.addView(meta);
        Button preview = styledButton(context, "Preview Bedrock compatibility",
                0xff1e2c40, 0xff141e2d, MinePilotTheme.BORDER_HIGHLIGHT, MinePilotTheme.TEXT_PRIMARY);
        preview.setEnabled(actions != null);
        String skillId = item.optString("id", "");
        preview.setOnClickListener(view -> {
            if (actions != null && skillId.startsWith("odyssey_")) actions.onStartRequested(skillId);
        });
        LinearLayout.LayoutParams buttonParams = new LinearLayout.LayoutParams(-1, -2);
        buttonParams.topMargin = dp(context, 8);
        panel.addView(preview, buttonParams);
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(-1, -2);
        params.bottomMargin = dp(context, 8);
        body.addView(panel, params);
    }

    private static void hero(Context context, LinearLayout body, String eyebrow, String title, String detail) {
        LinearLayout panel = new LinearLayout(context);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setPadding(dp(context, 16), dp(context, 16), dp(context, 16), dp(context, 16));
        GradientDrawable backdrop = new GradientDrawable(GradientDrawable.Orientation.TL_BR,
                new int[]{0xff17343c, 0xff131c2b});
        backdrop.setStroke(dp(context, 1), 0xff356b6e);
        backdrop.setCornerRadius(dp(context, 16));
        panel.setBackground(backdrop);
        TextView tag = text(context, eyebrow, 10, MinePilotTheme.CYAN, true);
        tag.setLetterSpacing(0.08f);
        panel.addView(tag);
        TextView heading = text(context, title, 26, MinePilotTheme.TEXT_PRIMARY, true);
        heading.setPadding(0, dp(context, 5), 0, dp(context, 4));
        panel.addView(heading);
        panel.addView(text(context, detail, 13, MinePilotTheme.TEXT_SECONDARY, false));
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(-1, -2);
        params.bottomMargin = dp(context, 12);
        body.addView(panel, params);
        MinePilotTheme.animateEntrance(panel, 0);
    }

    private static void section(Context context, LinearLayout body, String title) {
        TextView heading = text(context, title, 15, MinePilotTheme.TEXT_PRIMARY, true);
        heading.setPadding(dp(context, 2), dp(context, 14), 0, dp(context, 8));
        body.addView(heading);
    }

    private static void resourceSkill(Context context, LinearLayout body, WorkflowActions actions,
            String skillId, String name, String description) {
        LinearLayout panel = cardContainer(context, 0xff5a4a2b);
        panel.addView(MinePilotTheme.badge(context, "LEVEL 2 · ONE BLOCK · SERVER-VERIFIED", MinePilotTheme.WARNING),
                new LinearLayout.LayoutParams(-2, -2));
        TextView title = text(context, name, 18, MinePilotTheme.TEXT_PRIMARY, true);
        title.setPadding(0, dp(context, 6), 0, dp(context, 4));
        panel.addView(title);
        panel.addView(text(context, description, 13, MinePilotTheme.TEXT_SECONDARY, false));
        Button start = styledButton(context, "Choose block and gather",
                0xff223645, 0xff162330, MinePilotTheme.ACCENT, MinePilotTheme.ACCENT);
        start.setEnabled(actions != null);
        start.setOnClickListener(view -> {
            if (actions != null) actions.onResourceGatherRequested(skillId);
        });
        LinearLayout.LayoutParams buttonParams = new LinearLayout.LayoutParams(-1, -2);
        buttonParams.topMargin = dp(context, 10);
        panel.addView(start, buttonParams);
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(-1, -2);
        params.bottomMargin = dp(context, 9);
        body.addView(panel, params);
    }

    private static void workflowSkill(Context context, LinearLayout body, WorkflowActions actions,
            String skillId, String name, String description) {
        LinearLayout panel = cardContainer(context, MinePilotTheme.BORDER_HIGHLIGHT);
        panel.addView(MinePilotTheme.badge(context, "LEVEL 2 · CONFIRM BEFORE START", MinePilotTheme.WARNING),
                new LinearLayout.LayoutParams(-2, -2));
        TextView title = text(context, name, 18, MinePilotTheme.TEXT_PRIMARY, true);
        title.setPadding(0, dp(context, 6), 0, dp(context, 4));
        panel.addView(title);
        panel.addView(text(context, description, 13, MinePilotTheme.TEXT_SECONDARY, false));
        Button start = styledButton(context, "Review and start",
                0xff222f43, 0xff161f2f, MinePilotTheme.CYAN, MinePilotTheme.TEXT_PRIMARY);
        start.setEnabled(actions != null);
        start.setOnClickListener(view -> {
            if (actions != null) actions.onStartRequested(skillId);
        });
        LinearLayout.LayoutParams buttonParams = new LinearLayout.LayoutParams(-1, -2);
        buttonParams.topMargin = dp(context, 10);
        panel.addView(start, buttonParams);
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(-1, -2);
        params.bottomMargin = dp(context, 9);
        body.addView(panel, params);
    }

    private static String joinJsonArray(JSONArray values) {
        StringBuilder result = new StringBuilder();
        for (int i = 0; i < values.length(); i++) {
            if (i > 0) result.append(", ");
            result.append(values.optString(i, "unknown"));
        }
        return result.toString();
    }

    private static void skill(Context context, LinearLayout body, String name,
            String availability, int color, String description, int animIdx) {
        LinearLayout panel = cardContainer(context, MinePilotTheme.BORDER);
        panel.addView(MinePilotTheme.badge(context, availability, color),
                new LinearLayout.LayoutParams(-2, -2));
        TextView title = text(context, name, 17, MinePilotTheme.TEXT_PRIMARY, true);
        title.setPadding(0, dp(context, 6), 0, dp(context, 4));
        panel.addView(title);
        panel.addView(text(context, description, 13, MinePilotTheme.TEXT_SECONDARY, false));
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(-1, -2);
        params.bottomMargin = dp(context, 9);
        body.addView(panel, params);
        MinePilotTheme.animateEntrance(panel, animIdx);
    }

    private static LinearLayout cardContainer(Context context, int strokeColor) {
        LinearLayout panel = new LinearLayout(context);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setPadding(dp(context, 15), dp(context, 13), dp(context, 15), dp(context, 13));
        panel.setBackground(MinePilotTheme.bevelSurface(
                context, MinePilotTheme.SURFACE_ELEVATED, MinePilotTheme.SURFACE, strokeColor, 14));
        return panel;
    }

    private static Button styledButton(
            Context context, String title, int topColor, int bottomColor, int strokeColor, int textColor) {
        Button button = new Button(context);
        button.setText(title);
        button.setAllCaps(false);
        button.setTextSize(13.5f);
        button.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        button.setTextColor(textColor);
        button.setGravity(Gravity.CENTER);
        button.setMinimumHeight(dp(context, 48));
        button.setPadding(dp(context, 12), dp(context, 8), dp(context, 12), dp(context, 8));
        button.setBackground(new RippleDrawable(
                ColorStateList.valueOf(0x3373dab6),
                MinePilotTheme.bevelSurface(context, topColor, bottomColor, strokeColor, 12),
                null));
        return button;
    }

    private static TextView text(Context context, String value, float size, int color, boolean bold) {
        TextView text = new TextView(context);
        text.setText(value);
        text.setTextSize(size);
        text.setTextColor(color);
        if (bold) text.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        return text;
    }

    private static int dp(Context context, int value) { return MinePilotTheme.dp(context, value); }
}
