package ai.minepilot.app;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.FileAlreadyExistsException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Unexported, session-scoped Android -> same Node gameplay IPC.
 * The provider runs inside :friend_world; it never opens a second Xbox client.
 * A queued diagnostic command is NOT a server-confirmed gameplay action.
 */
public final class WorldSessionProvider extends ContentProvider {
    @Override public boolean onCreate() { return true; }

    @Override public Bundle call(String method, String sessionId, Bundle extras) {
        Bundle result = new Bundle();
        if (!XboxSignInService.started || !XboxSignInService.joining ||
                XboxSignInService.completedMessage != null) return result;
        Path status = XboxSignInService.statusPath;
        String id = status == null ? "" : status.getParent().getFileName().toString();
        if ("stop".equals(method)) {
            if (!id.isEmpty() && id.equals(sessionId)) {
                try {
                    Files.createFile(status.resolveSibling("stop-session"));
                    result.putBoolean("accepted", true);
                } catch (FileAlreadyExistsException alreadyStopping) {
                    result.putBoolean("accepted", true);
                } catch (IOException ignored) {
                    // The session may have closed while the request was in flight.
                }
            }
            return result;
        }

        if ("vision".equals(method)) {
            if (!id.isEmpty() && id.equals(sessionId) && status != null &&
                    !Files.exists(status.resolveSibling("stop-session"))) {
                writeVisionObservation(status.getParent(), extras, result);
            }
            return result;
        }

        if ("segmentation".equals(method)) {
            if (!id.isEmpty() && id.equals(sessionId) && status != null &&
                    !Files.exists(status.resolveSibling("stop-session"))) {
                writeSceneSegmentation(status.getParent(), extras, result);
            }
            return result;
        }

        if ("gameplay".equals(method)) {
            if (!id.isEmpty() && id.equals(sessionId) && status != null &&
                    !Files.exists(status.resolveSibling("stop-session"))) {
                queueGameplay(status.getParent(), extras, result);
            }
            return result;
        }
        if (!"status".equals(method)) return result;

        result.putString("session_id", id);
        JSONObject snapshot = XboxSignInService.readStatus();
        String phase = snapshot == null ? "" : snapshot.optString("phase");
        if (status != null && Files.exists(status.resolveSibling("stop-session"))) {
            result.putString("phase", "stopping");
        } else if ("spawned".equals(phase)) {
            result.putString("phase", "spawned");
            result.putLong("seconds", snapshot.optLong("seconds"));
            result.putLong("chunks", snapshot.optLong("chunks"));
            JSONObject vitals = snapshot.optJSONObject("vitals");
            if (vitals != null) {
                if (vitals.has("health")) result.putString("health", vitals.optString("health"));
                if (vitals.has("hunger")) result.putString("hunger", vitals.optString("hunger"));
                result.putString("assessment", vitals.optString("assessment"));
            }
            // Only sanitized, bounded numbers escape the child process.
            JSONObject gameplay = snapshot.optJSONObject("gameplay");
            if (gameplay != null) {
                result.putString("gameplay_state", gameplay.optString("state", ""));
                result.putString("movement", gameplay.optString("movement", "unavailable"));
                result.putString("movement_authority_source", gameplay.optString("movementAuthoritySource", "unknown"));
                result.putString("player_gamemode", gameplay.optString("playerGameMode", "unknown"));
                result.putString("world_gamemode", gameplay.optString("worldGameMode", "unknown"));
                result.putString("effective_gamemode", gameplay.optString("serverGameMode", "unknown"));
                if (!gameplay.isNull("difficulty"))
                    result.putInt("world_difficulty", gameplay.optInt("difficulty", -1));
                if (!gameplay.isNull("movementAuthority"))
                    result.putString("movement_authority", gameplay.optString("movementAuthority", ""));
                // Explicitly bounded, sanitized life telemetry from the authenticated
                // Bedrock client. No raw identity, chat, token or arbitrary JSON.
                JSONObject life = gameplay.optJSONObject("life");
                JSONObject botPosition = gameplay.optJSONObject("position");
                if (life != null) {
                    result.putBoolean("life_available", true);
                    String state = life.optString("state", "awaiting_world");
                    String intent = life.optString("intent", "observe");
                    if (state.matches("[a-z_]{1,36}")) result.putString("life_state", state);
                    if (intent.matches("[a-z_]{1,36}")) result.putString("life_intent", intent);
                    for (String key : new String[]{"health","hunger"}) {
                        Object value = life.opt(key);
                        if (value instanceof Number && Double.isFinite(((Number)value).doubleValue())) {
                            int count = ((Number)value).intValue();
                            if (count >= 0 && count <= 20)
                                result.putInt("life_" + key, count);
                        }
                    }
                    result.putInt("life_hostiles", Math.max(0, Math.min(24,
                            life.optInt("hostilesNearby", 0))));
                    JSONObject terrain = life.optJSONObject("localTerrain");
                    if (terrain != null) {
                        for (String key : new String[]{"walkable","hazard","blocked","unknown"})
                            result.putInt("life_" + key, Math.max(0, Math.min(25, terrain.optInt(key, 0))));
                    }
                    org.json.JSONArray nearby = life.optJSONArray("nearbyEntities");
                    if (nearby != null && botPosition != null) {
                        double bx = botPosition.optDouble("x", Double.NaN);
                        double bz = botPosition.optDouble("z", Double.NaN);
                        if (Double.isFinite(bx) && Double.isFinite(bz)) {
                            float[] vectors = new float[Math.min(24, nearby.length()) * 4];
                            int n = 0;
                            for (int i = 0; i < Math.min(24, nearby.length()); i++) {
                                JSONObject entity = nearby.optJSONObject(i);
                                if (entity == null) continue;
                                JSONObject pos = entity.optJSONObject("position");
                                if (pos == null) continue;
                                double dx = pos.optDouble("x", Double.NaN) - bx;
                                double dz = pos.optDouble("z", Double.NaN) - bz;
                                if (!Double.isFinite(dx) || !Double.isFinite(dz) ||
                                        Math.hypot(dx,dz) > 24) continue;
                                vectors[n++] = (float)dx;
                                vectors[n++] = (float)dz;
                                vectors[n++] = entity.optBoolean("hostile", false) ? 1f : 0f;
                                vectors[n++] = "player".equals(entity.optString("kind")) ? 1f : 0f;
                            }
                            result.putFloatArray("life_entity_vectors",
                                    java.util.Arrays.copyOf(vectors, n));
                        }
                    }
                }
                result.putInt("subchunk_requests_sent",
                        Math.max(0, Math.min(100000, gameplay.optInt("subchunkRequestsSent", 0))));
                result.putInt("subchunk_request_errors",
                        Math.max(0, Math.min(100000, gameplay.optInt("subchunkRequestErrors", 0))));
                result.putBoolean("block_network_ids_are_hashes",
                        gameplay.optBoolean("blockNetworkIdsAreHashes", false));
                result.putInt("server_custom_block_properties",
                        Math.max(0, Math.min(1024, gameplay.optInt("serverCustomBlockPropertiesCount", 0))));
                JSONObject odysseyWorkflow = gameplay.optJSONObject("odysseyWorkflow");
                if (odysseyWorkflow != null) {
                    String workflowStatus = odysseyWorkflow.optString("status", "");
                    String workflowSkill = odysseyWorkflow.optString("skillId", "");
                    String workflowReason = odysseyWorkflow.optString("reason", "");
                    if (workflowStatus.matches("[a-z_]{2,24}"))
                        result.putString("odyssey_workflow_status", workflowStatus);
                    if (workflowSkill.matches("[a-z][a-z0-9_]{2,47}"))
                        result.putString("odyssey_workflow_skill", workflowSkill);
                    String workflowPhase = odysseyWorkflow.optString("phase", "crafting");
                    if (workflowPhase.matches("[a-z_]{2,24}"))
                        result.putString("odyssey_workflow_phase", workflowPhase);
                    if (workflowReason.matches("[a-zA-Z0-9_:.-]{1,120}"))
                        result.putString("odyssey_workflow_reason", workflowReason);
                    result.putInt("odyssey_workflow_step",
                            Math.max(0, Math.min(32, odysseyWorkflow.optInt("stepIndex", 0))));
                    result.putInt("odyssey_workflow_steps",
                            Math.max(0, Math.min(32, odysseyWorkflow.optInt("stepCount", 0))));
                }
                JSONObject odysseyExecution = gameplay.optJSONObject("odysseyExecution");
                if (odysseyExecution != null) {
                    result.putInt("odyssey_executor_backed",
                            Math.max(0, Math.min(183, odysseyExecution.optInt("executorBackedCount", 0))));
                    result.putInt("odyssey_no_executor",
                            Math.max(0, Math.min(183, odysseyExecution.optInt("noExecutorRegisteredCount", 0))));
                }
                JSONObject containerSessions = gameplay.optJSONObject("containerSessions");
                if (containerSessions != null) {
                    result.putInt("container_open_count",
                            Math.max(0, Math.min(16, containerSessions.optInt("openCount", 0))));
                    org.json.JSONArray openContainers = containerSessions.optJSONArray("open");
                    if (openContainers != null) {
                        java.util.ArrayList<String> windows = new java.util.ArrayList<>();
                        java.util.ArrayList<String> descriptions = new java.util.ArrayList<>();
                        for (int i = 0; i < Math.min(8, openContainers.length()); i++) {
                            JSONObject container = openContainers.optJSONObject(i);
                            if (container == null) continue;
                            int windowId = container.optInt("windowId", -1);
                            int type = container.optInt("type", -1);
                            JSONObject position = container.optJSONObject("position");
                            if (windowId < 1 || windowId > 127 || type < 0 || type > 38 ||
                                    position == null) continue;
                            int x = position.optInt("x", Integer.MIN_VALUE);
                            int y = position.optInt("y", Integer.MIN_VALUE);
                            int z = position.optInt("z", Integer.MIN_VALUE);
                            if (Math.abs((long)x) > 30000000 || Math.abs((long)z) > 30000000 ||
                                    y < -256 || y > 512) continue;
                            windows.add(Integer.toString(windowId));
                            descriptions.add(windowId + ":" + type + ":" + x + "," + y + "," + z);
                        }
                        result.putStringArray("container_open_windows", windows.toArray(new String[0]));
                        result.putStringArray("container_open_descriptions", descriptions.toArray(new String[0]));
                    }
                }
                JSONObject mission = gameplay.optJSONObject("mission");
                if (mission != null) {
                    JSONObject activeMission = mission.optJSONObject("active");
                    JSONObject lastMission = mission.optJSONObject("last");
                    JSONObject previewMission = mission.optJSONObject("preview");
                    JSONObject builder = mission.optJSONObject("builder");
                    result.putBoolean("mission_active", activeMission != null);
                    JSONObject selected = activeMission != null ? activeMission : lastMission;
                    if (activeMission != null) {
                        String missionIdValue = activeMission.optString("missionId", "");
                        String owner = activeMission.optString("owner", "");
                        if (missionIdValue.matches("[a-z_]{1,40}")) result.putString("mission_id", missionIdValue);
                        if (owner.matches("[a-z_]{1,32}")) result.putString("mission_owner", owner);
                    } else if (lastMission != null) {
                        String missionIdValue = lastMission.optString("missionId", "");
                        String owner = lastMission.optString("owner", "");
                        if (missionIdValue.matches("[a-z_]{1,40}")) result.putString("mission_id", missionIdValue);
                        if (owner.matches("[a-z_]{1,32}")) result.putString("mission_owner", owner);
                    }
                    if (lastMission != null) {
                        String state = lastMission.optString("status", "");
                        String reason = lastMission.optString("reason", "");
                        if (state.matches("[a-z_]{1,24}")) result.putString("mission_status", state);
                        if (reason.matches("[a-zA-Z0-9_:.-]{1,96}"))
                            result.putString("mission_reason", reason);
                        result.putBoolean("mission_server_verified", lastMission.optBoolean("serverVerified", false));
                        result.putInt("mission_verified_steps", Math.max(0, Math.min(100000,
                                lastMission.optInt("verifiedSteps", 0))));
                    }
                    if (previewMission != null) {
                        String state = previewMission.optString("status", "");
                        String reason = previewMission.optString("reason", "");
                        String previewMissionIdValue = previewMission.optString("missionId", "");
                        if (state.matches("[a-z_]{1,24}")) result.putString("mission_preview_status", state);
                        if (reason.matches("[a-zA-Z0-9_:.-]{1,96}"))
                            result.putString("mission_preview_reason", reason);
                        if (previewMissionIdValue.matches("[a-z_]{1,40}")) result.putString("mission_preview_id", previewMissionIdValue);
                        String description = previewMission.optString("description", "");
                        if (description.length() <= 180 &&
                                description.matches("[a-zA-Z0-9 _·×,.-]{0,180}"))
                            result.putString("mission_preview_description", description);
                    }
                    if (builder != null) {
                        String state = builder.optString("status", "");
                        String reason = builder.optString("reason", "");
                        if (state.matches("[a-z_]{1,24}")) result.putString("mission_builder_status", state);
                        if (reason.matches("[a-zA-Z0-9_:.-]{1,96}"))
                            result.putString("mission_builder_reason", reason);
                        result.putInt("mission_builder_completed", Math.max(0, Math.min(14,
                                builder.optInt("completedBlocks", 0))));
                        result.putInt("mission_builder_total", Math.max(0, Math.min(14,
                                builder.optInt("totalBlocks", 0))));
                    }
                }
                JSONObject nemotron = gameplay.optJSONObject("nemotron");
                if (nemotron != null) {
                    result.putBoolean("nemotron_enabled", nemotron.optBoolean("enabled", false));
                    result.putBoolean("nemotron_configured", nemotron.optBoolean("configured", false));
                    result.putInt("nemotron_calls_hour", Math.max(0, Math.min(60, nemotron.optInt("callsLastHour", 0))));
                    result.putBoolean("nemotron_in_flight", nemotron.optBoolean("inFlight", false));
                    for (String key : new String[]{"state", "reason", "provider", "lastError"}) {
                        String value = nemotron.optString(key, "");
                        if (value.matches("[a-zA-Z0-9_:.-]{1,120}"))
                            result.putString("nemotron_" + key, value);
                    }
                    JSONObject decision = nemotron.optJSONObject("lastDecision");
                    if (decision != null) {
                        String intent = decision.optString("intent", "");
                        if (intent.matches("[a-z_]{1,32}")) result.putString("nemotron_intent", intent);
                    }
                    JSONObject execution = nemotron.optJSONObject("lastExecution");
                    if (execution != null) {
                        String state = execution.optString("status", "");
                        String reason = execution.optString("reason", "");
                        if (state.matches("[a-z_]{1,32}")) result.putString("nemotron_execution", state);
                        if (reason.matches("[a-zA-Z0-9_:.-]{1,120}")) result.putString("nemotron_execution_reason", reason);
                    }
                }
                JSONObject automaticMode = gameplay.optJSONObject("automaticMode");
                if (automaticMode != null) {
                    result.putBoolean("automatic_mode_enabled", automaticMode.optBoolean("enabled", false));
                    for (String key : new String[]{"phase", "reason"}) {
                        String value = automaticMode.optString(key, "");
                        if (value.matches("[a-z_]{1,72}"))
                            result.putString("automatic_mode_" + key, value);
                    }
                    result.putInt("automatic_mode_cycles_started", Math.max(0,
                            Math.min(100000, automaticMode.optInt("cyclesStarted", 0))));
                    result.putInt("automatic_mode_cycles_completed", Math.max(0,
                            Math.min(100000, automaticMode.optInt("cyclesCompleted", 0))));
                    result.putInt("automatic_mode_verified_steps", Math.max(0,
                            Math.min(10000000, automaticMode.optInt("totalVerifiedSteps", 0))));
                    JSONObject lastCycle = automaticMode.optJSONObject("lastCycle");
                    if (lastCycle != null) {
                        String outcome = lastCycle.optString("outcome", "");
                        String reason = lastCycle.optString("reason", "");
                        if (outcome.matches("[a-z_]{1,24}"))
                            result.putString("automatic_mode_last_outcome", outcome);
                        if (reason.matches("[a-z_]{1,80}"))
                            result.putString("automatic_mode_last_reason", reason);
                    }
                }
                JSONObject agent = gameplay.optJSONObject("gameplayAgent");
                if (agent != null) {
                    result.putBoolean("agent_active", agent.optBoolean("active",false));
                    for(String key : new String[]{"goal","phase","reason","execution"}) {
                        String value=agent.optString(key,"");
                        if (value.matches("[a-z_]{1,72}"))
                            result.putString("agent_" + key,value);
                    }
                    result.putInt("agent_attempted",Math.max(0,
                            Math.min(40,agent.optInt("attemptedSteps",0))));
                    result.putInt("agent_verified",Math.max(0,
                            Math.min(40,agent.optInt("serverVerifiedSteps",0))));
                    result.putInt("agent_failures",Math.max(0,
                            Math.min(2,agent.optInt("failures",0))));
                    result.putInt("agent_collected",Math.max(0,
                            Math.min(64,agent.optInt("collectedDrops",0))));
                }
                JSONObject capabilities=gameplay.optJSONObject("gameplaySkills");
                if(capabilities!=null) {
                    org.json.JSONArray known=capabilities.optJSONArray("skills");
                    int usable=0,preview=0,unsupported=0;
                    if(known!=null){
                        for(int i=0;i<Math.min(24,known.length());i++){
                            JSONObject skill=known.optJSONObject(i);
                            if(skill==null)continue;
                            String state=skill.optString("state","");
                            if("ready".equals(state)||"experimental".equals(state))
                                usable++;
                            else if("preview_only".equals(state)||"manual_experimental".equals(state)||
                                    "protocol_only".equals(state)||"partial".equals(state))
                                preview++;
                            else if("unsupported".equals(state))unsupported++;
                        }
                    }
                    result.putInt("gameplay_skill_ready",usable);
                    result.putInt("gameplay_skill_limited",preview);
                    result.putInt("gameplay_skill_unsupported",unsupported);
                    JSONObject nativeLibrary = capabilities.optJSONObject("nativeSkillLibrary");
                    if (nativeLibrary != null) {
                        result.putInt("native_skill_total", Math.max(0, Math.min(64,
                                nativeLibrary.optInt("total", 0))));
                        result.putInt("native_skill_executable", Math.max(0, Math.min(64,
                                nativeLibrary.optInt("executable", 0))));
                        JSONObject nativeCounts = nativeLibrary.optJSONObject("counts");
                        if (nativeCounts != null) {
                            result.putInt("native_skill_ready", Math.max(0, Math.min(64, nativeCounts.optInt("ready", 0))));
                            result.putInt("native_skill_experimental", Math.max(0, Math.min(64, nativeCounts.optInt("experimental", 0))));
                            result.putInt("native_skill_manual", Math.max(0, Math.min(64, nativeCounts.optInt("manual_experimental", 0))));
                            result.putInt("native_skill_blocked", Math.max(0, Math.min(64, nativeCounts.optInt("blocked", 0))));
                        }
                        org.json.JSONArray nativeEntries = nativeLibrary.optJSONArray("skills");
                        if (nativeEntries != null) {
                            java.util.ArrayList<String> ids = new java.util.ArrayList<>();
                            java.util.ArrayList<String> states = new java.util.ArrayList<>();
                            for (int i = 0; i < Math.min(32, nativeEntries.length()); i++) {
                                JSONObject entry = nativeEntries.optJSONObject(i);
                                if (entry == null) continue;
                                String skillId = entry.optString("id", "");
                                String state = entry.optString("status", "");
                                if (skillId.matches("[a-z][a-z0-9_]{2,47}") &&
                                        state.matches("[a-z_]{2,32}")) {
                                    ids.add(skillId);
                                    states.add(state);
                                }
                            }
                            result.putStringArray("native_skill_ids", ids.toArray(new String[0]));
                            result.putStringArray("native_skill_states", states.toArray(new String[0]));
                        }
                    }
                    JSONObject learning = capabilities.optJSONObject("learning");
                    if (learning != null) {
                        result.putString("learning_version", learning.optString("version", ""));
                        result.putInt("learning_learned", Math.max(0, Math.min(128, learning.optInt("learnedSkillCount", 0))));
                        result.putInt("learning_proposed", Math.max(0, Math.min(64, learning.optInt("proposedSkillCount", 0))));
                        result.putInt("learning_verified_total", Math.max(0, Math.min(10000000, learning.optInt("totalVerifiedNavigationSteps", 0))));
                        JSONObject odyssey = capabilities.optJSONObject("odysseyLibrary");
                        if (odyssey != null) {
                            result.putInt("odyssey_total", Math.max(0, Math.min(183, odyssey.optInt("total", 0))));
                            result.putInt("odyssey_ready", Math.max(0, Math.min(183, odyssey.optInt("ready", 0))));
                            result.putInt("odyssey_partial", Math.max(0, Math.min(183, odyssey.optInt("partial", 0))));
                            result.putInt("odyssey_manual", Math.max(0, Math.min(183, odyssey.optInt("manual", 0))));
                            result.putInt("odyssey_blocked", Math.max(0, Math.min(183, odyssey.optInt("blocked", 0))));
                        }
                        result.putInt("learning_legacy_records", Math.max(0, Math.min(128, learning.optInt("legacyVoyagerRecordCountMigrated", 0))));
                        JSONObject localAutopilot = learning.optJSONObject("localAutopilot");
                        if (localAutopilot != null) {
                            result.putBoolean("learning_autopilot_enabled", localAutopilot.optBoolean("enabled", false));
                            String autopilotReason = localAutopilot.optString("reason", "disabled");
                            if (autopilotReason.matches("[a-z_]{1,64}")) result.putString("learning_autopilot_reason", autopilotReason);
                        }
                        JSONObject curriculum = learning.optJSONObject("curriculumReadiness");
                        if (curriculum != null) {
                            result.putInt("learning_remaining_tasks", Math.max(0, Math.min(5,
                                    curriculum.optInt("remainingTaskCount", 0))));
                            result.putInt("learning_blocked_tasks", Math.max(0, Math.min(5,
                                    curriculum.optInt("blockedTaskCount", 0))));
                            JSONObject blocker = curriculum.optJSONObject("firstBlocker");
                            if (blocker != null) {
                                String blockerId = blocker.optString("id", "");
                                String blockerReason = blocker.optString("reason", "");
                                if (blockerId.matches("[a-z][a-z0-9_]{2,47}"))
                                    result.putString("learning_first_blocked_task", blockerId);
                                if (blockerReason.matches("[a-z_]{1,72}"))
                                    result.putString("learning_first_blocker", blockerReason);
                            }
                        }
                        JSONObject next = learning.optJSONObject("nextCurriculumTask");
                        if (next != null) {
                            String taskId = next.optString("id", "");
                            String goal = next.optString("goal", "");
                            String title = next.optString("title", "");
                            if (taskId.matches("[a-z][a-z0-9_]{2,47}")) result.putString("learning_next_task_id", taskId);
                            if (goal.matches("[a-z_]{1,32}")) result.putString("learning_next_task_goal", goal);
                            if (title.length() <= 100) result.putString("learning_next_task_title", title);
                        }
                        JSONObject activeTask = learning.optJSONObject("activeTask");
                        if (activeTask != null) {
                            result.putBoolean("learning_active", activeTask.optBoolean("active", false));
                            String taskId = activeTask.optString("id", "");
                            String goal = activeTask.optString("goal", "");
                            String taskPhase = activeTask.optString("phase", "");
                            String reason = activeTask.optString("reason", "");
                            String title = activeTask.optString("title", "");
                            if (taskId.matches("[a-z][a-z0-9_]{2,47}")) result.putString("learning_active_task_id", taskId);
                            if (goal.matches("[a-z_]{1,32}")) result.putString("learning_active_goal", goal);
                            if (taskPhase.matches("[a-z_]{1,32}")) result.putString("learning_active_phase", taskPhase);
                            if (reason.matches("[a-z_]{1,72}")) result.putString("learning_active_reason", reason);
                            if (title.length() <= 100) result.putString("learning_active_title", title);
                            result.putInt("learning_active_verified", Math.max(0, Math.min(40, activeTask.optInt("verifiedSteps", 0))));
                        } else {
                            result.putBoolean("learning_active", false);
                        }
                        org.json.JSONArray recent = learning.optJSONArray("recentRuns");
                        if (recent != null && recent.length() > 0) {
                            JSONObject last = recent.optJSONObject(recent.length() - 1);
                            if (last != null) {
                                String outcome = last.optString("outcome", "");
                                String reason = last.optString("reason", "");
                                String taskId = last.optString("taskId", "");
                                if (outcome.matches("[a-z_]{1,24}")) result.putString("learning_last_outcome", outcome);
                                if (reason.matches("[a-z_]{1,80}")) result.putString("learning_last_reason", reason);
                                if (taskId.matches("[a-z][a-z0-9_]{2,47}")) result.putString("learning_last_task_id", taskId);
                            }
                        }
                    }
                }
                JSONObject intelligence = gameplay.optJSONObject("intelligence");
                if (intelligence != null) {
                    result.putBoolean("brain_available", true);
                    for (String key : new String[]{"goal","action","reason","execution"}) {
                        String value=intelligence.optString(key, "");
                        if (value.matches("[a-z_]{1,48}"))
                            result.putString("brain_" + key, value);
                    }
                    result.putInt("brain_priority", Math.max(0,
                            Math.min(100, intelligence.optInt("priority", 0))));
                    result.putInt("brain_memory_cells", Math.max(0,
                            Math.min(64, intelligence.optInt("memoryCells", 0))));
                    result.putInt("brain_decisions", Math.max(0,
                            intelligence.optInt("decisionCount", 0)));
                    result.putBoolean("brain_world_verified",
                            intelligence.optBoolean("verifiedWorld", false));
                    String positionMode = intelligence.optString("positionMode", "stale");
                    if (positionMode.matches("[a-z_]{1,32}"))
                        result.putString("brain_position_mode", positionMode);
                    result.putBoolean("brain_position_usable",
                            intelligence.optBoolean("positionUsable", false));
                    JSONObject outcomes = intelligence.optJSONObject("outcomes");
                    if (outcomes != null) {
                        result.putInt("brain_verified_steps", Math.max(0,
                                outcomes.optInt("verified", 0)));
                        result.putInt("brain_failed_steps", Math.max(0,
                                outcomes.optInt("failed", 0)));
                    }
                }
                JSONObject firstPerson = gameplay.optJSONObject("firstPerson");
                if (firstPerson != null) {
                    result.putBoolean("fp_available", firstPerson.optBoolean("available", false));
                    String reason = firstPerson.optString("reason", "awaiting_camera");
                    if (reason.matches("[a-z_]{1,40}")) result.putString("fp_reason", reason);
                    if (firstPerson.optBoolean("available", false)) {
                        double yaw = firstPerson.optDouble("yaw", Double.NaN);
                        double pitch = firstPerson.optDouble("pitch", Double.NaN);
                        if (Double.isFinite(yaw) && Double.isFinite(pitch) &&
                                Math.abs(yaw) <= 36000 && Math.abs(pitch) <= 89.9) {
                            result.putFloat("fp_yaw", (float)yaw);
                            result.putFloat("fp_pitch", (float)pitch);
                            org.json.JSONArray cubes = firstPerson.optJSONArray("cubes");
                            if (cubes != null) {
                                float[] output = new float[Math.min(144,cubes.length())*5];
                                int n=0;
                                for(int i=0;i<Math.min(144,cubes.length());i++) {
                                    org.json.JSONArray cube=cubes.optJSONArray(i);
                                    if(cube==null || cube.length()!=5)continue;
                                    double x=cube.optDouble(0,Double.NaN),
                                            y=cube.optDouble(1,Double.NaN),
                                            z=cube.optDouble(2,Double.NaN);
                                    int type=cube.optInt(3,0);
                                    int mask=cube.optInt(4,0);
                                    if(!Double.isFinite(x)||!Double.isFinite(y)||!Double.isFinite(z)||
                                            Math.abs(x)>8||Math.abs(y)>8||Math.abs(z)>8||
                                            type<1||type>8||mask<1||mask>63)continue;
                                    output[n++]=(float)x;output[n++]=(float)y;
                                    output[n++]=(float)z;output[n++]=type;
                                    output[n++]=mask;
                                }
                                result.putFloatArray("fp_blocks",java.util.Arrays.copyOf(output,n));
                            }
                            org.json.JSONArray entities = firstPerson.optJSONArray("entities");
                            if(entities!=null){
                                float[] output=new float[Math.min(16,entities.length())*4];
                                int n=0;
                                for(int i=0;i<Math.min(16,entities.length());i++){
                                    org.json.JSONArray entity=entities.optJSONArray(i);
                                    if(entity==null || entity.length()!=4)continue;
                                    double x=entity.optDouble(0,Double.NaN),
                                            y=entity.optDouble(1,Double.NaN),
                                            z=entity.optDouble(2,Double.NaN);
                                    int type=entity.optInt(3,0);
                                    if(!Double.isFinite(x)||!Double.isFinite(y)||!Double.isFinite(z)||
                                            Math.abs(x)>17||Math.abs(y)>17||Math.abs(z)>17||
                                            type<1||type>3)continue;
                                    output[n++]=(float)x;output[n++]=(float)y;
                                    output[n++]=(float)z;output[n++]=type;
                                }
                                result.putFloatArray("fp_entities",java.util.Arrays.copyOf(output,n));
                            }
                        } else {
                            result.putBoolean("fp_available",false);
                            result.putString("fp_reason","camera_rotation_unobserved");
                        }
                    }
                }
                JSONObject spawnHandshake = gameplay.optJSONObject("spawnHandshake");
                if (spawnHandshake != null) {
                    result.putBoolean("spawn_loading_completed", spawnHandshake.optBoolean("loadingCompleted", false));
                    result.putInt("spawn_loading_packets", spawnHandshake.optInt("loadingPacketsSent", 0));
                    result.putInt("spawn_respawn_acks", spawnHandshake.optInt("respawnAcknowledged", 0));
                    result.putInt("spawn_handshake_errors", spawnHandshake.optInt("handshakeErrors", 0));
                }
                JSONObject terrainCheck = gameplay.optJSONObject("terrainCheck");
                if (terrainCheck != null) {
                    String gate = terrainCheck.optString("reason", "");
                    if (gate.matches("[a-z_]{1,64}")) result.putString("movement_terrain_gate", gate);
                    result.putInt("movement_terrain_unknown_cells", Math.max(0, terrainCheck.optInt("unknownCells", 0)));
                    result.putInt("movement_terrain_requestable_cells", Math.max(0, terrainCheck.optInt("requestableCells", 0)));
                    result.putInt("movement_terrain_unrequestable_cells", Math.max(0, terrainCheck.optInt("unrequestableCells", 0)));
                    result.putInt("movement_terrain_sections_requested", Math.max(0, terrainCheck.optInt("subchunksRequested", 0)));
                }
                JSONObject terrainSummary = gameplay.optJSONObject("terrain");
                if (terrainSummary != null) {
                    result.putInt("movement_decoded_sections", Math.max(0, terrainSummary.optInt("decodedSections", 0)));
                    result.putInt("movement_decode_errors", Math.max(0, terrainSummary.optInt("decodeErrors", 0)));
                    result.putInt("movement_registry_entries", Math.max(0, terrainSummary.optInt("registryEntries", 0)));
                }
                result.putInt("movement_subchunk_response_packets", Math.max(0, gameplay.optInt("subchunkResponsePackets", 0)));
                result.putInt("movement_subchunk_response_successes", Math.max(0, gameplay.optInt("subchunkResponseSuccesses", 0)));
                result.putInt("movement_subchunk_response_failures", Math.max(0, gameplay.optInt("subchunkResponseFailures", 0)));
                JSONObject manualInput = gameplay.optJSONObject("manualInput");
                if (manualInput != null) {
                    result.putBoolean("movement_input_active", manualInput.optBoolean("active", false));
                    String inputStatus = manualInput.optString("status", "");
                    String inputReason = manualInput.optString("reason", "");
                    if (inputStatus.matches("[a-z_]{1,32}")) result.putString("movement_input_state", inputStatus);
                    if (inputReason.matches("[a-z_]{1,64}")) result.putString("movement_input_reason", inputReason);
                }
                JSONObject movementPresence = gameplay.optJSONObject("movementPresence");
                if (movementPresence != null) {
                    String presenceState = movementPresence.optString("state", "");
                    String presenceReason = movementPresence.optString("reason", "");
                    if (presenceState.matches("[a-z_]{1,24}"))
                        result.putString("movement_presence_state", presenceState);
                    if (presenceReason.matches("[a-z_]{1,64}"))
                        result.putString("movement_presence_reason", presenceReason);
                    int attempts = movementPresence.optInt("attempts", 0);
                    if (attempts >= 0 && attempts <= 100000)
                        result.putInt("movement_presence_attempts", attempts);
                }
                JSONObject runtimeExtensions = gameplay.optJSONObject("runtimeExtensions");
                if (runtimeExtensions != null) {
                    JSONObject capabilityAssessment = runtimeExtensions.optJSONObject("capabilityAssessment");
                    if (capabilityAssessment != null) {
                        String state = capabilityAssessment.optString("status", "");
                        if (state.matches("[a-z_]{1,24}"))
                            result.putString("runtime_capability_state", state);
                        org.json.JSONArray missing = capabilityAssessment.optJSONArray("missing");
                        if (missing != null) {
                            java.util.ArrayList<String> values = new java.util.ArrayList<>();
                            for (int i = 0; i < Math.min(6, missing.length()); i++) {
                                String value = missing.optString(i, "");
                                if (value.matches("[a-zA-Z][a-zA-Z0-9_]{0,31}")) values.add(value);
                            }
                            result.putStringArray("runtime_capability_missing", values.toArray(new String[0]));
                        }
                    }
                    JSONObject worldAwareness = runtimeExtensions.optJSONObject("worldAwareness");
                    if (worldAwareness != null) {
                        String awarenessState = worldAwareness.optString("status", "");
                        if (awarenessState.matches("[a-z_]{1,24}"))
                            result.putString("world_awareness_state", awarenessState);
                        JSONObject freshness = worldAwareness.optJSONObject("freshness");
                        if (freshness != null) {
                            result.putBoolean("world_awareness_fresh", freshness.optBoolean("fresh", false));
                            long ageMs = freshness.optLong("ageMs", -1);
                            if (ageMs >= 0 && ageMs <= 600000)
                                result.putLong("world_awareness_age_ms", ageMs);
                        }
                        JSONObject counts = worldAwareness.optJSONObject("counts");
                        if (counts != null) {
                            for (String key : new String[]{"players", "hostiles", "passive", "neutral", "drops", "unknown"}) {
                                result.putInt("world_nearby_" + key,
                                        Math.max(0, Math.min(32, counts.optInt(key, 0))));
                            }
                        }
                        JSONObject terrain = worldAwareness.optJSONObject("terrain");
                        if (terrain != null) {
                            for (String key : new String[]{"walkable", "blocked", "hazard", "unknown"}) {
                                result.putInt("world_terrain_" + key,
                                        Math.max(0, Math.min(289, terrain.optInt(key, 0))));
                            }
                            String terrainState = terrain.optString("status", "");
                            if (terrainState.matches("[a-z_]{1,24}"))
                                result.putString("world_terrain_state", terrainState);
                        }
                        JSONObject layers = worldAwareness.optJSONObject("layers");
                        if (layers != null) {
                            for (String layerId : new String[]{"primary", "secondary", "tertiary"}) {
                                JSONObject layer = layers.optJSONObject(layerId);
                                if (layer == null) continue;
                                String prefix = "world_layer_" + layerId + "_";
                                String layerState = layer.optString("status", "");
                                if (layerState.matches("[a-z_]{1,24}"))
                                    result.putString(prefix + "state", layerState);
                                result.putInt(prefix + "radius", Math.max(0, Math.min(64, layer.optInt("radius", 0))));
                                result.putInt(prefix + "sampled", Math.max(0, Math.min(4096, layer.optInt("sampledCells", 0))));
                                result.putInt(prefix + "walkable", Math.max(0, Math.min(4096, layer.optInt("walkable", 0))));
                                result.putInt(prefix + "blocked", Math.max(0, Math.min(4096, layer.optInt("blocked", 0))));
                                result.putInt(prefix + "hazard", Math.max(0, Math.min(4096, layer.optInt("hazard", 0))));
                                result.putInt(prefix + "unknown", Math.max(0, Math.min(4096, layer.optInt("unknown", 0))));
                                double coverage = layer.optDouble("coverage", -1);
                                if (Double.isFinite(coverage) && coverage >= 0 && coverage <= 1)
                                    result.putFloat(prefix + "coverage", (float) coverage);
                                JSONObject entityCounts = layer.optJSONObject("entities");
                                if (entityCounts != null) {
                                    result.putInt(prefix + "hostiles", Math.max(0, Math.min(32, entityCounts.optInt("hostiles", 0))));
                                    result.putInt(prefix + "players", Math.max(0, Math.min(32, entityCounts.optInt("players", 0))));
                                    result.putInt(prefix + "passive", Math.max(0, Math.min(32, entityCounts.optInt("passive", 0))));
                                }
                            }
                        }
                    }
                    JSONObject stuckRecovery = runtimeExtensions.optJSONObject("stuckRecovery");
                    JSONObject stuckAssessment = stuckRecovery == null ? null :
                            stuckRecovery.optJSONObject("lastAssessment");
                    if (stuckAssessment != null) {
                        result.putBoolean("movement_stuck_suspected",
                                stuckAssessment.optBoolean("stuck", false));
                        String stuckReason = stuckAssessment.optString("reason", "");
                        if (stuckReason.matches("[a-z_]{1,64}"))
                            result.putString("movement_stuck_reason", stuckReason);
                        double progress = stuckAssessment.optDouble("progress", Double.NaN);
                        if (Double.isFinite(progress) && progress >= 0 && progress <= 1000)
                            result.putFloat("movement_stuck_progress", (float) progress);
                    }
                }
                JSONObject position = gameplay.optJSONObject("position");
                if (position != null) {
                    result.putString("position", position.optString("x") + ", "
                            + position.optString("y") + ", " + position.optString("z"));
                }
                result.putInt("nearby_players", gameplay.optInt("visiblePlayers", 0));
                result.putInt("corrections", gameplay.optInt("correctionCount", 0));
                JSONObject movementSystem = gameplay.optJSONObject("movementSystem");
                if (movementSystem != null) {
                    result.putBoolean("movement_ready", movementSystem.optBoolean("available", false));
                    result.putString("movement_capability", movementSystem.optString("capability", "unavailable"));
                    result.putInt("movement_frames", Math.max(0, movementSystem.optInt("framesSent", 0)));
                    result.putInt("movement_corrections", Math.max(0, movementSystem.optInt("corrections", 0)));
                    result.putBoolean("movement_unconfirmed", movementSystem.optBoolean("unconfirmedMovement", false));
                    JSONObject lastInput = movementSystem.optJSONObject("lastInput");
                    if (lastInput != null) {
                        String tick = lastInput.optString("tick", "");
                        if (tick.matches("[0-9]{1,24}"))
                            result.putString("movement_last_input_tick", tick);
                        org.json.JSONArray inputFlags = lastInput.optJSONArray("input");
                        if (inputFlags != null) {
                            java.util.ArrayList<String> flags = new java.util.ArrayList<>();
                            for (int i = 0; i < Math.min(10, inputFlags.length()); i++) {
                                String flag = inputFlags.optString(i, "");
                                if (flag.matches("[a-z_]{1,64}")) flags.add(flag);
                            }
                            result.putString("movement_last_input_flags", String.join(", ", flags));
                        }
                    }
                    JSONObject terrain = movementSystem.optJSONObject("terrain");
                    result.putBoolean("movement_terrain_ready", terrain != null && !terrain.optBoolean("unknown", true));
                    if (terrain != null) {
                        result.putInt("movement_terrain_queries", Math.max(0, terrain.optInt("queries", 0)));
                        org.json.JSONArray missingCells = terrain.optJSONArray("unknownCells");
                        if (missingCells != null && missingCells.length() > 0) {
                            JSONObject firstMissing = missingCells.optJSONObject(0);
                            if (firstMissing != null) {
                                int x = firstMissing.optInt("x", Integer.MIN_VALUE);
                                int y = firstMissing.optInt("y", Integer.MIN_VALUE);
                                int z = firstMissing.optInt("z", Integer.MIN_VALUE);
                                if (Math.abs((long) x) <= 30000000 && y >= -256 && y <= 512 &&
                                        Math.abs((long) z) <= 30000000) {
                                    result.putString("movement_unknown_position", x + "," + y + "," + z);
                                }
                                String missingReason = firstMissing.optString("reason", "");
                                if (missingReason.matches("[a-z_]{1,64}"))
                                    result.putString("movement_unknown_reason", missingReason);
                            }
                        }
                    }
                    JSONObject physics = movementSystem.optJSONObject("physics");
                    if (physics != null) {
                        result.putInt("movement_physics_blocks", Math.max(0, physics.optInt("blocks", 0)));
                        result.putInt("movement_physics_states", Math.max(0, physics.optInt("states", 0)));
                    }
                    JSONObject last = movementSystem.optJSONObject("lastMovementResult");
                    if (last != null) {
                        String movementStatus = last.optString("status", "");
                        String reason = last.optString("reason", "");
                        if (movementStatus.matches("[a-z_]{1,32}")) result.putString("movement_last_status", movementStatus);
                        if (reason.matches("[a-z_]{1,64}")) result.putString("movement_last_reason", reason);
                    }
                }
                JSONObject layer = gameplay.optJSONObject("layerOne");
                if (layer != null) {
                    JSONObject task = layer.optJSONObject("task");
                    if (task != null) {
                        result.putString("gameplay_task", task.optString("type"));
                        result.putString("gameplay_task_state", task.optString("state"));
                        result.putString("gameplay_task_reason", task.optString("reason"));
                    }
                    result.putString("movement_owner", layer.optString("movementOwner", ""));
                    result.putBoolean("safety_hold", layer.optBoolean("safetyHold"));
                    JSONObject inventory = layer.optJSONObject("inventory");
                    if (inventory != null) {
                        result.putBoolean("inventory_known", inventory.optBoolean("known"));
                        result.putInt("inventory_slots", inventory.optInt("slotCount"));
                        result.putInt("inventory_occupied", inventory.optInt("occupiedSlots"));
                    }
                }
                JSONObject follow = gameplay.optJSONObject("layerTwo");
                if (follow != null) {
                    JSONObject preview = follow.optJSONObject("preview");
                    if (preview != null) {
                        result.putString("follow_goal", preview.optString("goal", ""));
                        result.putString("follow_state", preview.optString("status", ""));
                        result.putString("follow_reason", preview.optString("reason", ""));
                        if (!preview.isNull("distance")) result.putString("follow_distance", preview.optString("distance"));
                        if (!preview.isNull("heading")) result.putString("follow_heading", preview.optString("heading"));
                        result.putString("follow_player", preview.optString("targetName", ""));
                    }
                    result.putBoolean("home_known", follow.optBoolean("homeKnown", false));
                    org.json.JSONArray names = follow.optJSONArray("visiblePlayerNames");
                    if (names != null) {
                        StringBuilder namesPreview = new StringBuilder();
                        for (int i = 0; i < Math.min(names.length(), 8); i++) {
                            String name = names.optString(i, "");
                            if (!name.matches("[a-zA-Z0-9_ #.\\-]{1,32}")) continue;
                            if (namesPreview.length() > 0) namesPreview.append(", ");
                            namesPreview.append(name);
                        }
                        result.putString("visible_player_names", namesPreview.toString());
                    }
                    JSONObject equipment = follow.optJSONObject("equipment");
                    if (equipment != null && equipment.optBoolean("known")) {
                        result.putInt("equipment_slot", equipment.optInt("slot", -1));
                        result.putString("equipment_item_id", equipment.optString("itemId", ""));
                    }
                }
                JSONObject resources = gameplay.optJSONObject("layerThree");
                if (resources != null) {
                    result.putInt("resource_drops", resources.optInt("observedDrops", 0));
                    result.putInt("resource_blocks", resources.optInt("observedBlockUpdates", 0));
                    result.putInt("resource_items", resources.optInt("registeredItems", 0));
                    result.putBoolean("resource_inventory_known", resources.optBoolean("inventoryKnown", false));
                    org.json.JSONArray nearby = resources.optJSONArray("nearbyItemNames");
                    if (nearby != null) {
                        StringBuilder labels = new StringBuilder();
                        for (int i = 0; i < Math.min(nearby.length(), 8); i++) {
                            String name = nearby.optString(i, "");
                            if (!name.matches("minecraft:[a-z0-9_./-]{1,80}")) continue;
                            if (labels.length() > 0) labels.append(", ");
                            labels.append(name);
                        }
                        result.putString("resource_nearby_items", labels.toString());
                    }
                    JSONObject route = resources.optJSONObject("route");
                    if (route != null) {
                        result.putString("resource_state", route.optString("status", ""));
                        result.putString("resource_reason", route.optString("reason", ""));
                        result.putString("resource_target_name", route.optString("itemName", ""));
                        result.putInt("resource_requested", route.optInt("requested", 0));
                        result.putInt("resource_observed", route.optInt("observed", 0));
                        if (!route.isNull("distance")) result.putString("resource_distance", route.optString("distance"));
                        if (!route.isNull("heading")) result.putString("resource_heading", route.optString("heading"));
                    }
                }
                JSONObject survival = gameplay.optJSONObject("layerFour");
                if (survival != null) {
                    result.putString("survival_level", survival.optString("level", "unknown"));
                    result.putString("survival_reason", survival.optString("reason", ""));
                    result.putString("survival_task_status", survival.optString("taskStatus", ""));
                    result.putString("survival_paused_goal", survival.optString("pausedGoal", ""));
                    if (!survival.isNull("isNight")) {
                        result.putString("survival_night", survival.optBoolean("isNight") ? "yes" : "no");
                    }
                    org.json.JSONArray foods = survival.optJSONArray("foodOptions");
                    if (foods != null) {
                        StringBuilder labels = new StringBuilder();
                        for (int i = 0; i < Math.min(foods.length(), 8); i++) {
                            JSONObject food = foods.optJSONObject(i);
                            if (food == null) continue;
                            String name = food.optString("item", "");
                            int count = food.optInt("count");
                            if (!name.matches("minecraft:[a-z0-9_./-]{1,80}") || count < 1) continue;
                            if (labels.length() != 0) labels.append(", ");
                            labels.append(name).append(" x").append(count);
                        }
                        result.putString("survival_foods", labels.toString());
                    }
                    JSONObject plannedFood = survival.optJSONObject("foodPlan");
                    if (plannedFood != null) {
                        String name = plannedFood.optString("item", "");
                        if (name.matches("minecraft:[a-z0-9_./-]{1,80}")) result.putString("survival_food_plan", name);
                    }
                }
                JSONObject construction = gameplay.optJSONObject("layerFive");
                if (construction != null) {
                    result.putString("build_kind", construction.optString("kind", "none"));
                    result.putString("build_state", construction.optString("state", ""));
                    result.putString("build_reason", construction.optString("reason", ""));
                    String material = construction.optString("material", "");
                    if (material.matches("minecraft:[a-z0-9_./-]{1,80}"))
                        result.putString("build_material", material);
                    result.putInt("build_required", construction.optInt("required", 0));
                    result.putInt("build_count", construction.optInt("blockCount", 0));
                    result.putInt("build_observed_updates", construction.optInt("observedNearbyBlockUpdates", 0));
                    if (!construction.isNull("onHand")) result.putInt("build_onhand", construction.optInt("onHand"));
                    if (!construction.isNull("missing")) result.putInt("build_missing", construction.optInt("missing"));
                    if (!construction.isNull("suggestedLogs")) result.putInt("build_logs_needed", construction.optInt("suggestedLogs"));
                    if (!construction.isNull("logsOnHand")) result.putInt("build_logs_onhand", construction.optInt("logsOnHand"));
                }
                JSONObject workflow = gameplay.optJSONObject("layerSix");
                if (workflow != null) {
                    result.putString("workflow_kind", workflow.optString("kind", "none"));
                    result.putString("workflow_state", workflow.optString("state", ""));
                    result.putString("workflow_next", workflow.optString("nextStep", ""));
                    result.putInt("workflow_checkpoint", workflow.optInt("checkpoint", 0));
                    result.putInt("workflow_total", workflow.optInt("totalSteps", 0));
                    result.putInt("workflow_containers", workflow.optInt("containersObserved", 0));
                    result.putInt("workflow_updates", workflow.optInt("recentBlockUpdates", 0));
                    result.putInt("workflow_walkable", workflow.optInt("verifiedWalkableTiles", 0));
                }
                JSONObject terrain = gameplay.optJSONObject("terrain");
                if (terrain != null) {
                    result.putInt("terrain_sections", terrain.optInt("decodedSections", 0));
                    result.putInt("terrain_decode_errors", terrain.optInt("decodeErrors", 0));
                    result.putBoolean("terrain_registry_ready", terrain.optBoolean("collisionClassificationReady", false));
                }
                JSONObject perception = gameplay.optJSONObject("perception");
                JSONObject worldAwareness = perception == null ? null : perception.optJSONObject("worldAwareness");
                if (worldAwareness != null) {
                    String awarenessStatus = worldAwareness.optString("status", "");
                    if (awarenessStatus.matches("[a-z_]{1,24}"))
                        result.putString("perception_awareness_status", awarenessStatus);
                    result.putBoolean("perception_awareness_fresh", worldAwareness.optBoolean("fresh", false));
                    result.putInt("perception_awareness_age_ms", Math.max(0,
                            Math.min(600000, worldAwareness.optInt("ageMs", 0))));
                    JSONObject counts = worldAwareness.optJSONObject("counts");
                    if (counts != null) {
                        result.putInt("perception_players", Math.max(0, Math.min(32, counts.optInt("players", 0))));
                        result.putInt("perception_hostiles", Math.max(0, Math.min(32, counts.optInt("hostiles", 0))));
                        result.putInt("perception_passive", Math.max(0, Math.min(32, counts.optInt("passive", 0))));
                        result.putInt("perception_drops", Math.max(0, Math.min(32, counts.optInt("drops", 0))));
                    }
                    JSONObject layers = worldAwareness.optJSONObject("layers");
                    if (layers != null) {
                        for (String layerName : new String[]{"primary", "secondary", "tertiary"}) {
                            JSONObject awarenessLayerJson = layers.optJSONObject(layerName);
                            if (awarenessLayerJson == null) continue;
                            String layerStatus = awarenessLayerJson.optString("status", "");
                            if (layerStatus.matches("[a-z_]{1,24}"))
                                result.putString("perception_" + layerName + "_status", layerStatus);
                            for (String measure : new String[]{"walkable", "blocked", "hazard", "unknown", "hostiles", "players"}) {
                                result.putInt("perception_" + layerName + "_" + measure,
                                        Math.max(0, Math.min(4096, awarenessLayerJson.optInt(measure, 0))));
                            }
                            if (awarenessLayerJson.has("radius"))
                                result.putInt("perception_" + layerName + "_radius",
                                        Math.max(0, Math.min(64, awarenessLayerJson.optInt("radius", 0))));
                            if (awarenessLayerJson.has("coverage")) {
                                double coverage = awarenessLayerJson.optDouble("coverage", 0);
                                result.putFloat("perception_" + layerName + "_coverage",
                                        (float) Math.max(0, Math.min(1, coverage)));
                            }
                        }
                    }
                }
                JSONObject route = gameplay.optJSONObject("navigationRoute");
                if (route != null) {
                    result.putString("terrain_route_status", route.optString("status", ""));
                    result.putString("terrain_route_reason", route.optString("reason", ""));
                    result.putInt("terrain_route_length", route.optJSONArray("path") == null
                        ? 0 : route.optJSONArray("path").length());
                }
                JSONObject breaker = gameplay.optJSONObject("blockBreak");
                if(breaker!=null) {
                    result.putString("block_break_status", breaker.optString("status", "idle"));
                    result.putString("block_break_reason", breaker.optString("reason", ""));
                    result.putInt("block_break_frames", breaker.optInt("frames", 0));
                    result.putBoolean("block_break_changed", breaker.optBoolean("serverChanged", false));
                }
                JSONObject resourceGathering = gameplay.optJSONObject("resourceGathering");
                if (resourceGathering != null) {
                    result.putString("resource_gather_status", resourceGathering.optString("status",
                            resourceGathering.optString("state", "idle")));
                    result.putString("resource_gather_type", resourceGathering.optString("resource", ""));
                    result.putString("resource_gather_block", resourceGathering.optString("blockName", ""));
                    result.putString("resource_gather_reason", resourceGathering.optString("reason", ""));
                    result.putBoolean("resource_gather_block_changed", resourceGathering.optBoolean("blockChanged", false));
                    result.putBoolean("resource_gather_inventory_verified", resourceGathering.optBoolean("inventoryVerified", false));
                }
                JSONObject recipes = gameplay.optJSONObject("craftingRecipes");
                if (recipes != null) {
                    JSONArray guide = recipes.optJSONArray("guide");
                    result.putInt("crafting_guide_count", guide == null ? 0 : guide.length());
                    result.putInt("crafting_server_recipe_count", Math.max(0, recipes.optInt("supported", 0)));
                }
                JSONObject autonomy = gameplay.optJSONObject("autonomy");
                if (autonomy != null) {
                    result.putBoolean("autonomy_active", autonomy.optBoolean("active", false));
                    result.putString("autonomy_phase", autonomy.optString("phase", "idle"));
                    result.putString("autonomy_reason", autonomy.optString("stopReason", ""));
                    result.putInt("autonomy_attempted", autonomy.optInt("attemptedSteps", 0));
                    result.putInt("autonomy_verified", autonomy.optInt("serverVerifiedSteps", 0));
                    result.putInt("autonomy_predicted_steps", autonomy.optInt("predictionSteps", 0));
                }
                JSONObject navigator = gameplay.optJSONObject("addonNavigation");
                if (navigator != null) {
                    result.putString("addon_nav_owner", navigator.optString("owner", "none"));
                    result.putString("addon_nav_state", navigator.optString("state", "idle"));
                    result.putString("addon_nav_reason", navigator.optString("reason", ""));
                    result.putInt("addon_nav_stuck", navigator.optInt("stuckSamples", 0));
                }
                JSONObject advisor = gameplay.optJSONObject("layerSeven");
                if (advisor != null) {
                    result.putString("advisor_mode", advisor.optString("mode", "off"));
                    result.putInt("advisor_journal_count", advisor.optInt("journalSize", 0));
                    JSONObject recommendation = advisor.optJSONObject("recommendation");
                    if (recommendation != null) {
                        result.putString("advisor_action", recommendation.optString("action", "none"));
                        result.putString("advisor_reason", recommendation.optString("reason", ""));
                        result.putString("advisor_state", recommendation.optString("status", ""));
                    }
                }
                JSONObject readiness = gameplay.optJSONObject("layerEight");
                if (readiness != null) {
                    result.putString("beta_stage", readiness.optString("stage", "awaiting_world"));
                    result.putBoolean("beta_ready", readiness.optBoolean("releaseReady", false));
                    result.putBoolean("beta_autonomous", readiness.optBoolean("autonomousGameplayReady", false));
                    result.putBoolean("beta_plan_eligible", readiness.optBoolean("commandEligible", false));
                    result.putString("beta_plan_reason", readiness.optString("commandReason", ""));
                    org.json.JSONArray blockers = readiness.optJSONArray("blockers");
                    if (blockers != null) {
                        StringBuilder reasons = new StringBuilder();
                        for (int i = 0; i < Math.min(4, blockers.length()); i++) {
                            String code = blockers.optString(i, "");
                            if (!code.matches("[a-z_]{1,64}")) continue;
                            if (reasons.length() > 0) reasons.append(", ");
                            reasons.append(code);
                        }
                        result.putString("beta_blockers", reasons.toString());
                    }
                }
                JSONObject command = gameplay.optJSONObject("lastCommand");
                if (command != null) {
                    String commandStatus = command.optString("status", "");
                    String commandReason = command.optString("reason", "");
                    result.putString("last_command", commandStatus + ": " + commandReason);
                    if (commandStatus.matches("[a-z_]{1,32}"))
                        result.putString("last_command_status", commandStatus);
                    if (commandReason.matches("[a-z_]{1,80}"))
                        result.putString("last_command_reason", commandReason);
                    String executionStage = command.optString("executionStage", "");
                    if (executionStage.matches("[a-z_]{1,64}"))
                        result.putString("last_command_execution_stage", executionStage);
                    result.putBoolean("last_command_dispatch_accepted",
                            command.optBoolean("dispatchAccepted", false));
                    String serverConfirmation = command.optString("serverConfirmation", "");
                    if (serverConfirmation.matches("[a-z_]{1,64}"))
                        result.putString("last_command_server_confirmation", serverConfirmation);
                    String primitive = command.optString("primitive", "");
                    if (primitive.matches("getLogsCount|getPlanksCount|checkBlockAbove|checkBlocksAround|findSuitablePosition")) {
                        result.putString("last_command_primitive", primitive);
                        Object observed = command.opt("result");
                        String observedText = observed == null ? "" : observed.toString();
                        if (observedText.length() > 2048) observedText = observedText.substring(0, 2048);
                        result.putString("last_command_result", observedText);
                        result.putBoolean("last_command_read_only", command.optBoolean("readOnly", false));
                    }
                    if (primitive.matches("goto|exploreUntil|mineBlock|equipAxe|equipHoe|equipPickaxe|equipSword|craftRecipe|openContainer|transferItems|consumeFood|placeBlockSurvival")) {
                        result.putString("last_command_primitive", primitive);
                        result.putBoolean("last_command_dispatch_accepted", command.optBoolean("dispatchAccepted", false));
                        result.putBoolean("last_command_awaiting_server_confirmation",
                                command.optBoolean("awaitingServerConfirmation", false));
                        String itemName = command.optString("itemName", "");
                        if (!itemName.isEmpty()) result.putString("last_command_item_name", itemName);
                        String crafted = command.optString("resultItem", "");
                        if (!crafted.isEmpty()) result.putString("last_command_craft_item", crafted);
                        String recipeId = command.optString("recipeId", "");
                        if (!recipeId.isEmpty()) result.putString("last_command_recipe_id", recipeId);
                        int craftedCount = command.optInt("timesCrafted", 0);
                        if (craftedCount > 0 && craftedCount <= 8) result.putInt("last_command_craft_count", craftedCount);
                        int selectedSlot = command.optInt("selectedSlot", -1);
                        if (selectedSlot >= 0 && selectedSlot <= 8)
                            result.putInt("last_command_selected_slot", selectedSlot);
                    }
                    JSONObject gameplayPostcondition = command.optJSONObject("gameplayPostcondition");
                    if (gameplayPostcondition != null) {
                        result.putBoolean("last_command_postcondition_verified",
                                gameplayPostcondition.optBoolean("postconditionVerified", false));
                        String kind = gameplayPostcondition.optString("kind", "");
                        if (kind.matches("[a-z_]{1,32}"))
                            result.putString("last_command_gameplay_kind", kind);
                        if (gameplayPostcondition.optBoolean("serverBlockVerified", false))
                            result.putBoolean("last_command_block_verified", true);
                        if (gameplayPostcondition.optBoolean("serverInventoryVerified", false))
                            result.putBoolean("last_command_inventory_verified", true);
                    }
                    JSONObject odysseyPreview = command.optJSONObject("odysseyPreview");
                    if (odysseyPreview != null) {
                        String skillId = odysseyPreview.optString("skillId", "");
                        String previewStatus = odysseyPreview.optString("status", "");
                        String compatibilityBand = odysseyPreview.optString("compatibilityBand", "");
                        String previewReason = odysseyPreview.optString("reason", "");
                        if (skillId.matches("odyssey_[a-z][a-z0-9_]{2,47}"))
                            result.putString("last_odyssey_preview_skill", skillId);
                        if (previewStatus.matches("[a-z_]{2,32}"))
                            result.putString("last_odyssey_preview_status", previewStatus);
                        if (compatibilityBand.matches("[a-z_]{2,64}"))
                            result.putString("last_odyssey_preview_band", compatibilityBand);
                        if (previewReason.matches("[a-z_]{1,120}"))
                            result.putString("last_odyssey_preview_reason", previewReason);
                        org.json.JSONArray gaps = odysseyPreview.optJSONArray("remainingGaps");
                        if (gaps != null) {
                            StringBuilder summary = new StringBuilder();
                            for (int i = 0; i < Math.min(6, gaps.length()); i++) {
                                String gap = gaps.optString(i, "");
                                if (!gap.matches("[a-zA-Z0-9_:./-]{1,96}")) continue;
                                if (summary.length() > 0) summary.append(", ");
                                summary.append(gap);
                            }
                            result.putString("last_odyssey_preview_gaps", summary.toString());
                        }
                        // A compatibility preview is never a gameplay dispatch.
                        result.putBoolean("last_odyssey_preview_executable", false);
                    }
                }
            }
        } else if ("failed".equals(phase) || "stopped".equals(phase) || "disconnected".equals(phase)) {
            result.putString("phase", phase);
        } else {
            result.putString("phase", "connecting");
        }
        return result;
    }

    private static void queueManualInput(Path directory, Bundle extras, Bundle result) {
        if (extras == null) return;
        String action = extras.getString("action", "");
        boolean active = "manual_move".equals(action);
        if (!active && !"manual_stop".equals(action)) return;
        String requestId = UUID.randomUUID().toString();
        Path destination = directory.resolve("manual-input-state.json");
        Path temporary = directory.resolve("manual-input-" + requestId + ".tmp");
        try {
            JSONObject state = new JSONObject()
                    .put("version", "minepilot.manual-input.v1")
                    .put("requestId", requestId)
                    .put("active", active);
            if (active) {
                if (!extras.getBoolean("confirmed", false)) return;
                String mode = extras.getString("motion_mode", "");
                int ticks = extras.getInt("motion_ticks", -1);
                if (!"vector".equals(mode) && !"forward".equals(mode) && !"backward".equals(mode) &&
                        !"strafe_left".equals(mode) && !"strafe_right".equals(mode) &&
                        !"turn_left".equals(mode) && !"turn_right".equals(mode) &&
                        !"look_up".equals(mode) && !"look_down".equals(mode) &&
                        !"jump".equals(mode) && !"sprint".equals(mode) && !"sneak".equals(mode)) return;
                if (ticks < 1 || ticks > 8) return;
                float motionX = extras.getFloat("motion_x", 0f);
                float motionY = extras.getFloat("motion_y", 0f);
                if (!Float.isFinite(motionX) || !Float.isFinite(motionY) ||
                        Math.abs(motionX) > 1f || Math.abs(motionY) > 1f) return;
                state.put("mode", mode).put("ticks", ticks)
                        .put("motionX", motionX).put("motionY", motionY)
                        .put("jump", extras.getBoolean("jump", false))
                        .put("sprint", extras.getBoolean("sprint", false))
                        .put("sneak", extras.getBoolean("sneak", false))
                        // Refreshed by the UI while held; killed/paused UI cannot leave movement active.
                        .put("expiresAt", System.currentTimeMillis() + 1400L);
            }
            Files.write(temporary, state.toString().getBytes(StandardCharsets.UTF_8),
                    StandardOpenOption.CREATE_NEW, StandardOpenOption.WRITE);
            Files.move(temporary, destination, StandardCopyOption.ATOMIC_MOVE,
                    StandardCopyOption.REPLACE_EXISTING);
            result.putString("request_id", requestId);
            result.putBoolean("accepted", true);
            result.putString("queue_stage", active ? "manual_input_saved_locally" : "manual_input_released");
        } catch (Exception ignored) {
            // The input file is private to this session and never contains account credentials.
        } finally {
            try { Files.deleteIfExists(temporary); } catch (IOException ignored) {}
        }
    }

    /** Accepts only bounded detection metadata, never screenshots or arbitrary files. */
    private static void writeVisionObservation(Path directory, Bundle extras, Bundle result) {
        if (directory == null || extras == null) return;
        String raw = extras.getString("observation_json", "");
        if (raw.isEmpty() || raw.length() > 20 * 1024) return;
        Path temporary = directory.resolve("vision-observation-" + UUID.randomUUID() + ".tmp");
        try {
            JSONObject input = new JSONObject(raw);
            if (!"minepilot.vision.v1".equals(input.optString("schema"))) return;
            long sequence = input.optLong("sequence", -1);
            long capturedAt = input.optLong("capturedAtMs", -1);
            int width = input.optInt("width", 0);
            int height = input.optInt("height", 0);
            long now = System.currentTimeMillis();
            if (sequence <= 0 || capturedAt < now - 2000 || capturedAt > now + 250 ||
                    width < 64 || width > 8192 || height < 64 || height > 8192) return;
            JSONArray source = input.optJSONArray("detections");
            if (source == null || source.length() > 32) return;
            JSONArray safe = new JSONArray();
            for (int i = 0; i < source.length(); i++) {
                JSONObject item = source.optJSONObject(i);
                if (item == null) continue;
                String label = item.optString("label", "").trim();
                double score = item.optDouble("score", Double.NaN);
                double left = item.optDouble("left", Double.NaN);
                double top = item.optDouble("top", Double.NaN);
                double right = item.optDouble("right", Double.NaN);
                double bottom = item.optDouble("bottom", Double.NaN);
                if (!label.matches("[a-zA-Z0-9 _:-]{1,48}") ||
                        !Double.isFinite(score) || score < 0 || score > 1 ||
                        !Double.isFinite(left) || !Double.isFinite(top) ||
                        !Double.isFinite(right) || !Double.isFinite(bottom) ||
                        left < 0 || top < 0 || right > 1 || bottom > 1 ||
                        right <= left || bottom <= top) continue;
                safe.put(new JSONObject().put("label", label).put("score", score)
                        .put("left", left).put("top", top).put("right", right).put("bottom", bottom));
            }
            JSONObject output = new JSONObject().put("schema", "minepilot.vision.v1")
                    .put("sequence", sequence).put("capturedAtMs", capturedAt)
                    .put("width", width).put("height", height).put("detections", safe);
            Files.write(temporary, output.toString().getBytes(StandardCharsets.UTF_8),
                    StandardOpenOption.CREATE_NEW, StandardOpenOption.WRITE);
            Path destination = directory.resolve("vision-observation.json");
            try {
                Files.move(temporary, destination, StandardCopyOption.ATOMIC_MOVE,
                        StandardCopyOption.REPLACE_EXISTING);
            } catch (java.nio.file.AtomicMoveNotSupportedException unsupported) {
                Files.move(temporary, destination, StandardCopyOption.REPLACE_EXISTING);
            }
            result.putBoolean("accepted", true);
            result.putLong("sequence", sequence);
            result.putInt("detections", safe.length());
        } catch (Exception ignored) {
            // Invalid observations are discarded without affecting Bedrock gameplay.
        } finally {
            try { Files.deleteIfExists(temporary); } catch (IOException ignored) {}
        }
    }

    private static void writeSceneSegmentation(Path directory, Bundle extras, Bundle result) {
        if (directory == null || extras == null) return;
        String raw = extras.getString("segmentation_json", "");
        if (raw.isEmpty() || raw.length() > 12 * 1024) return;
        Path temporary = directory.resolve("scene-segmentation-" + UUID.randomUUID() + ".tmp");
        try {
            JSONObject input = new JSONObject(raw);
            if (!"minepilot.segmentation.v1".equals(input.optString("schema"))) return;
            long sequence = input.optLong("sequence", -1);
            long capturedAt = input.optLong("capturedAtMs", -1);
            int width = input.optInt("width", 0);
            int height = input.optInt("height", 0);
            int gridWidth = input.optInt("gridWidth", 0);
            int gridHeight = input.optInt("gridHeight", 0);
            long now = System.currentTimeMillis();
            if (sequence <= 0 || capturedAt < now - 4500 || capturedAt > now + 250 ||
                    width < 64 || width > 8192 || height < 64 || height > 8192 ||
                    gridWidth != 32 || gridHeight != 18) return;
            JSONArray sourceCategories = input.optJSONArray("categories");
            JSONArray sourceGrid = input.optJSONArray("grid");
            if (sourceCategories == null || sourceCategories.length() < 2 ||
                    sourceCategories.length() > 32 || sourceGrid == null ||
                    sourceGrid.length() != gridWidth * gridHeight) return;
            JSONArray categories = new JSONArray();
            for (int i = 0; i < sourceCategories.length(); i++) {
                String label = sourceCategories.optString(i, "").trim();
                if (!label.matches("[a-zA-Z0-9 _:-]{1,40}")) return;
                categories.put(label);
            }
            JSONArray grid = new JSONArray();
            for (int i = 0; i < sourceGrid.length(); i++) {
                int category = sourceGrid.optInt(i, -1);
                if (category < 0 || category >= categories.length()) return;
                grid.put(category);
            }
            JSONObject output = new JSONObject().put("schema", "minepilot.segmentation.v1")
                    .put("sequence", sequence).put("capturedAtMs", capturedAt)
                    .put("width", width).put("height", height)
                    .put("gridWidth", gridWidth).put("gridHeight", gridHeight)
                    .put("categories", categories).put("grid", grid);
            Files.write(temporary, output.toString().getBytes(StandardCharsets.UTF_8),
                    StandardOpenOption.CREATE_NEW, StandardOpenOption.WRITE);
            Path destination = directory.resolve("scene-segmentation.json");
            try {
                Files.move(temporary, destination, StandardCopyOption.ATOMIC_MOVE,
                        StandardCopyOption.REPLACE_EXISTING);
            } catch (java.nio.file.AtomicMoveNotSupportedException unsupported) {
                Files.move(temporary, destination, StandardCopyOption.REPLACE_EXISTING);
            }
            result.putBoolean("accepted", true);
            result.putLong("sequence", sequence);
            result.putInt("grid_cells", grid.length());
        } catch (Exception ignored) {
            // A malformed or stale segmentation result must never interrupt the Bedrock session.
        } finally {
            try { Files.deleteIfExists(temporary); } catch (IOException ignored) {}
        }
    }

    private static void queueGameplay(Path directory, Bundle extras, Bundle result) {
        if (extras == null) return;
        String action = extras.getString("action", "");
        if ("manual_move".equals(action) || "manual_stop".equals(action)) {
            queueManualInput(directory, extras, result);
            return;
        }
        if (!"status".equals(action) && !"inspect".equals(action) && !"wait".equals(action) &&
                !"stay".equals(action) && !"set_home".equals(action) &&
                !"plan_follow".equals(action) && !"plan_return".equals(action) &&
                !"plan_collect".equals(action) && !"inspect_block".equals(action) &&
                !"plan_food".equals(action) && !"plan_shelter".equals(action) &&
                !"plan_craft_planks".equals(action) && !"plan_workflow".equals(action) &&
                !"review_checkpoint".equals(action) && !"advisor_mode".equals(action) &&
                !"advisor_review".equals(action) && !"nemotron_mode".equals(action) &&
                !"nemotron_review".equals(action) && !"mission_preview".equals(action) &&
                !"mission_start".equals(action) && !"mission_stop".equals(action) &&
                !"stop_movement".equals(action) && !"manual_move".equals(action) &&
                !"manual_stop".equals(action) && !"immediate_respawn".equals(action) &&
                !"verified_step".equals(action) &&
                !"autonomy_follow".equals(action) && !"follow_player".equals(action) && !"autonomy_stop".equals(action) &&
                !"agent_start".equals(action) && !"agent_stop".equals(action) &&
                !"experimental_break".equals(action) && !"learning_start".equals(action) && !"native_skill_start".equals(action) &&
                !"learning_stop".equals(action) && !"learning_propose".equals(action) &&
                !"learning_autopilot_start".equals(action) && !"learning_autopilot_stop".equals(action) &&
                !"odyssey_observe".equals(action) && !"odyssey_execute".equals(action)) return;
        boolean confirmed = extras.getBoolean("confirmed", false);
        if (("manual_move".equals(action) || "verified_step".equals(action) ||
                "autonomy_follow".equals(action) || "follow_player".equals(action) ||
                "agent_start".equals(action) || "learning_start".equals(action) || "native_skill_start".equals(action) ||
                "learning_propose".equals(action) || "learning_autopilot_start".equals(action) ||
                "nemotron_mode".equals(action) || "nemotron_review".equals(action) ||
                "mission_start".equals(action) ||
                "odyssey_observe".equals(action) || "odyssey_execute".equals(action) || "experimental_break".equals(action)) && !confirmed) return;
        String requestId = UUID.randomUUID().toString();
        Path inbox = directory.resolve("gameplay-command.json");
        Path temporary = directory.resolve("gameplay-command-" + requestId + ".tmp");
        try {
            if (Files.exists(inbox)) return; // Single pending command, no silent overwrite.
            JSONObject command = new JSONObject()
                    .put("version", "minepilot.gameplay.v1")
                    .put("requestId", requestId)
                    .put("action", action);
            if ("plan_follow".equals(action) || "follow_player".equals(action)) {
                String name = extras.getString("player_name", "");
                if (!name.matches("[a-zA-Z0-9_ #.\\-]{1,32}")) return;
                command.put("playerName", name);
            }
            if ("nemotron_mode".equals(action)) {
                command.put("confirmed", true).put("enabled", extras.getBoolean("enabled", false));
            }
            if ("mission_preview".equals(action) || "mission_start".equals(action)) {
                String missionId = extras.getString("mission_id", "");
                if (!java.util.Arrays.asList("guardian_escort", "survival_patrol", "safe_exploration",
                        "return_home", "retrieve_selected_drop", "voyager_skill", "builder_shelter_walls")
                        .contains(missionId)) return;
                command.put("missionId", missionId);
                if ("guardian_escort".equals(missionId)) {
                    String name = extras.getString("player_name", "").trim();
                    if (!name.matches("[a-zA-Z0-9_ #.\\-]{1,32}")) return;
                    command.put("playerName", name);
                }
                if ("voyager_skill".equals(missionId)) {
                    String taskId = extras.getString("task_id", "");
                    if (!taskId.matches("[a-z][a-z0-9_]{2,47}")) return;
                    command.put("taskId", taskId);
                }
                String material = extras.getString("material", "").trim();
                if (!material.isEmpty()) {
                    if (!material.matches("minecraft:[a-z0-9_./-]{1,80}")) return;
                    command.put("material", material);
                }
                if ("mission_start".equals(action)) command.put("confirmed", true);
            }
            if ("learning_start".equals(action)) {
                String taskId = extras.getString("task_id", "");
                if (!taskId.matches("[a-z][a-z0-9_]{2,47}")) return;
                command.put("taskId", taskId).put("confirmed", true);
            }
            if ("native_skill_start".equals(action)) {
                String skillId = extras.getString("skill_id", "");
                if (!skillId.matches("[a-z][a-z0-9_]{2,47}")) return;
                boolean execute = extras.getBoolean("execute", false);
                command.put("skillId", skillId).put("confirmed", true)
                        .put("execute", execute);
                if ("wood_gathering".equals(skillId) || "stone_gathering".equals(skillId)) {
                    String source = extras.getString("block_position", "").trim();
                    String[] coordinates = source.split(",", -1);
                    if (coordinates.length != 3) return;
                    int x, y, z;
                    try {
                        x = Integer.parseInt(coordinates[0].trim());
                        y = Integer.parseInt(coordinates[1].trim());
                        z = Integer.parseInt(coordinates[2].trim());
                    } catch (NumberFormatException invalid) { return; }
                    if (Math.abs((long) x) > 30000000 || Math.abs((long) z) > 30000000 ||
                            y < -256 || y > 512) return;
                    command.put("args", new JSONObject().put("position",
                            new JSONObject().put("x", x).put("y", y).put("z", z)));
                }
            }
            if ("odyssey_observe".equals(action)) {
                String primitive = extras.getString("primitive", "");
                if (!"getLogsCount".equals(primitive) && !"getPlanksCount".equals(primitive) &&
                        !"checkBlockAbove".equals(primitive) && !"checkBlocksAround".equals(primitive) &&
                        !"findSuitablePosition".equals(primitive)) return;
                JSONObject args = new JSONObject();
                String source = extras.getString("block_position", "").trim();
                if (!source.isEmpty()) {
                    String[] coordinates = source.split(",", -1);
                    if (coordinates.length != 3) return;
                    int bx, by, bz;
                    try {
                        bx = Integer.parseInt(coordinates[0].trim());
                        by = Integer.parseInt(coordinates[1].trim());
                        bz = Integer.parseInt(coordinates[2].trim());
                    } catch (NumberFormatException invalid) { return; }
                    if (Math.abs((long) bx) > 30000000 || Math.abs((long) bz) > 30000000 ||
                            by < -256 || by > 512) return;
                    args.put("position", new JSONObject().put("x", bx).put("y", by).put("z", bz));
                } else if ("checkBlockAbove".equals(primitive)) {
                    return; // This primitive needs an explicit block coordinate.
                }
                command.put("primitive", primitive).put("args", args).put("confirmed", true);
            }
            if ("odyssey_execute".equals(action)) {
                String primitive = extras.getString("primitive", "");
                JSONObject args = new JSONObject();
                if ("goto".equals(primitive)) {
                    String source = extras.getString("target_position", "").trim();
                    String[] coordinates = source.split(",", -1);
                    if (coordinates.length != 3) return;
                    double x, y, z;
                    try {
                        x = Double.parseDouble(coordinates[0].trim());
                        y = Double.parseDouble(coordinates[1].trim());
                        z = Double.parseDouble(coordinates[2].trim());
                    } catch (NumberFormatException invalid) { return; }
                    if (!Double.isFinite(x) || !Double.isFinite(y) || !Double.isFinite(z) ||
                            Math.abs(x) > 30000000 || Math.abs(z) > 30000000 || y < -256 || y > 512) return;
                    args.put("targetPosition", new JSONObject().put("x", x).put("y", y).put("z", z));
                } else if ("mineBlock".equals(primitive)) {
                    String source = extras.getString("block_position", "").trim();
                    String[] coordinates = source.split(",", -1);
                    if (coordinates.length != 3) return;
                    int x, y, z;
                    try {
                        x = Integer.parseInt(coordinates[0].trim());
                        y = Integer.parseInt(coordinates[1].trim());
                        z = Integer.parseInt(coordinates[2].trim());
                    } catch (NumberFormatException invalid) { return; }
                    if (Math.abs((long) x) > 30000000 || Math.abs((long) z) > 30000000 ||
                            y < -256 || y > 512) return;
                    args.put("position", new JSONObject().put("x", x).put("y", y).put("z", z));
                } else if ("craftRecipe".equals(primitive)) {
                    String itemName = extras.getString("item_name", "").trim().toLowerCase(java.util.Locale.ROOT);
                    int timesCrafted = extras.getInt("times_crafted", 1);
                    if (!itemName.matches("minecraft:[a-z0-9_./-]{1,80}") || timesCrafted < 1 || timesCrafted > 8) return;
                    args.put("resultItem", itemName).put("timesCrafted", timesCrafted);
                    String recipeId = extras.getString("recipe_id", "").trim();
                    if (!recipeId.isEmpty()) {
                        if (!recipeId.matches("[a-zA-Z0-9_.:/-]{1,128}")) return;
                        args.put("recipeId", recipeId);
                    }
                } else if ("openContainer".equals(primitive)) {
                    String source = extras.getString("block_position", "").trim();
                    String[] coordinates = source.split(",", -1);
                    if (coordinates.length != 3) return;
                    int x, y, z;
                    try {
                        x = Integer.parseInt(coordinates[0].trim());
                        y = Integer.parseInt(coordinates[1].trim());
                        z = Integer.parseInt(coordinates[2].trim());
                    } catch (NumberFormatException invalid) { return; }
                    if (Math.abs((long) x) > 30000000 || Math.abs((long) z) > 30000000 ||
                            y < -64 || y > 319) return;
                    int face = extras.getInt("face", 1);
                    if (face < 0 || face > 5) return;
                    args.put("position", new JSONObject().put("x", x).put("y", y).put("z", z))
                            .put("face", face);
                } else if ("transferItems".equals(primitive)) {
                    String[] containerFields = new String[]{"source_container", "destination_container"};
                    String[] windowFields = new String[]{"source_window", "destination_window"};
                    String[] dynamicFields = new String[]{"source_dynamic_container", "destination_dynamic_container"};
                    String[] slotFields = new String[]{"source_slot", "destination_slot"};
                    JSONObject[] addresses = new JSONObject[2];
                    java.util.Set<String> allowedContainers = new java.util.HashSet<>(java.util.Arrays.asList(
                            "hotbar_and_inventory", "inventory", "container", "barrel", "shulker",
                            "furnace_ingredient", "furnace_fuel", "furnace_output",
                            "blast_furnace_ingredient", "smoker_ingredient", "armor", "offhand"));
                    for (int i = 0; i < 2; i++) {
                        String containerId = extras.getString(containerFields[i], "").trim();
                        int windowId = extras.getInt(windowFields[i], i == 0 ? 0 : 1);
                        int dynamicId = extras.getInt(dynamicFields[i], -1);
                        int slot = extras.getInt(slotFields[i], -1);
                        boolean playerContainer = "hotbar_and_inventory".equals(containerId) ||
                                "inventory".equals(containerId) || "armor".equals(containerId) ||
                                "offhand".equals(containerId);
                        if (!allowedContainers.contains(containerId) ||
                                windowId < 0 || windowId > 127 || slot < 0 || slot > 255 ||
                                (windowId == 0 && !playerContainer) ||
                                (windowId > 0 && playerContainer) ||
                                (dynamicId != -1 && (dynamicId < 0 || dynamicId > 255))) return;
                        JSONObject container = new JSONObject().put("container_id", containerId);
                        if (dynamicId >= 0) container.put("dynamic_container_id", dynamicId);
                        addresses[i] = new JSONObject().put("window_id", windowId)
                                .put("container", container).put("slot", slot);
                    }
                    int count = extras.getInt("transfer_count", 1);
                    if (count < 1 || count > 255) return;
                    args.put("sourceAddress", addresses[0])
                            .put("destinationAddress", addresses[1]).put("count", count);
                } else if ("consumeFood".equals(primitive)) {
                    String containerId = extras.getString("source_container", "hotbar_and_inventory").trim();
                    int windowId = extras.getInt("source_window", 0);
                    int slot = extras.getInt("source_slot", -1);
                    if (!("hotbar_and_inventory".equals(containerId) || "inventory".equals(containerId)) ||
                            windowId != 0 || slot < 0 || slot > 35) return;
                    args.put("sourceAddress", new JSONObject().put("window_id", windowId)
                            .put("container", new JSONObject().put("container_id", containerId))
                            .put("slot", slot));
                } else if ("placeBlockSurvival".equals(primitive) || "placeItem".equals(primitive)) {
                    String source = extras.getString("support_position", "").trim();
                    String[] coordinates = source.split(",", -1);
                    if (coordinates.length != 3) return;
                    int x, y, z;
                    try {
                        x = Integer.parseInt(coordinates[0].trim());
                        y = Integer.parseInt(coordinates[1].trim());
                        z = Integer.parseInt(coordinates[2].trim());
                    } catch (NumberFormatException invalid) { return; }
                    if (Math.abs((long) x) > 30000000 || Math.abs((long) z) > 30000000 ||
                            y < -64 || y > 319) return;
                    int face = extras.getInt("face", -1);
                    if (face < 0 || face > 5) return;
                    args.put("supportPosition", new JSONObject().put("x", x).put("y", y).put("z", z))
                            .put("face", face);
                } else if ("placeBlock".equals(primitive)) {
                    String source = extras.getString("block_position", "").trim();
                    String[] coordinates = source.split(",", -1);
                    if (coordinates.length != 3) return;
                    int x, y, z;
                    try {
                        x = Integer.parseInt(coordinates[0].trim());
                        y = Integer.parseInt(coordinates[1].trim());
                        z = Integer.parseInt(coordinates[2].trim());
                    } catch (NumberFormatException invalid) { return; }
                    if (Math.abs((long) x) > 30000000 || Math.abs((long) z) > 30000000 ||
                            y < -64 || y > 319) return;
                    String blockId = extras.getString("block_id", "").trim();
                    if (!blockId.matches("(?i)^(?:minecraft:)?[a-z0-9_./-]{1,80}$")) return;
                    args.put("position", new JSONObject().put("x", x).put("y", y).put("z", z));
                    args.put("blockId", blockId.toLowerCase(java.util.Locale.ROOT));
                } else if (!"exploreUntil".equals(primitive) && !"equipAxe".equals(primitive) &&
                        !"equipHoe".equals(primitive) && !"equipPickaxe".equals(primitive) &&
                        !"equipSword".equals(primitive) && !"mineBlock".equals(primitive) &&
                        !"placeBlock".equals(primitive) && !"placeBlockSurvival".equals(primitive) && !"placeItem".equals(primitive) &&
                        !"craftRecipe".equals(primitive) && !"transferItems".equals(primitive) &&
                        !"consumeFood".equals(primitive) && !"openContainer".equals(primitive)) {
                    return;
                }
                command.put("primitive", primitive).put("args", args).put("confirmed", true);
            }
            if ("learning_propose".equals(action)) {
                String skillJson = extras.getString("skill_json", "");
                if (skillJson.length() < 2 || skillJson.length() > 1200) return;
                JSONObject skill = new JSONObject(skillJson);
                command.put("skill", skill).put("confirmed", true);
            }
            if ("agent_start".equals(action)) {
                String goal=extras.getString("agent_goal","");
                if (!"auto".equals(goal) && !"survive".equals(goal) && !"explore".equals(goal) &&
                        !"follow".equals(goal) &&
                        !"return_home".equals(goal) && !"gather".equals(goal)) return;
                command.put("goal",goal);
                if ("follow".equals(goal)) {
                    String name=extras.getString("player_name","");
                    if (!name.isEmpty()) {
                        if (!name.matches("[a-zA-Z0-9_ #.\\\\-]{1,32}")) return;
                        command.put("playerName",name);
                    }
                }
            }
            if ("plan_collect".equals(action)) {
                String itemName = extras.getString("item_name", "");
                int itemCount = extras.getInt("item_count", -1);
                if (!itemName.matches("minecraft:[a-z0-9_./-]{1,80}") ||
                        itemCount < 1 || itemCount > 64) return;
                command.put("itemName", itemName).put("count", itemCount);
            }
            if ("plan_shelter".equals(action) || "plan_craft_planks".equals(action)) {
                String material = extras.getString("item_name", "");
                if (!material.matches("minecraft:(oak|spruce|birch|jungle|acacia|dark_oak|mangrove|cherry|bamboo|crimson|warped|pale_oak)_planks")) return;
                command.put("material", material);
                if ("plan_craft_planks".equals(action)) {
                    int count = extras.getInt("item_count", -1);
                    if (count < 1 || count > 256) return;
                    command.put("count", count);
                }
            }
            if ("plan_workflow".equals(action)) {
                String kind = extras.getString("item_name", "");
                if (!"farm_preview".equals(kind) && !"storage_preview".equals(kind) &&
                        !"collect_preview".equals(kind)) return;
                command.put("workflowKind", kind);
            }
            if ("review_checkpoint".equals(action)) {
                String checkpoint = extras.getString("checkpoint", "");
                if (!"observe".equals(checkpoint) && !"inventory".equals(checkpoint) &&
                        !"terrain".equals(checkpoint) && !"recipe".equals(checkpoint)) return;
                command.put("checkpoint", checkpoint);
            }
            if ("advisor_mode".equals(action)) {
                String mode = extras.getString("item_name", "");
                if (!"suggestions".equals(mode) && !"off".equals(mode)) return;
                command.put("mode", mode);
            }
            if ("manual_move".equals(action)) {
                String mode = extras.getString("motion_mode", "");
                int ticks = extras.getInt("motion_ticks", -1);
                if (!"vector".equals(mode) && !"forward".equals(mode) && !"backward".equals(mode) &&
                    !"strafe_left".equals(mode) && !"strafe_right".equals(mode) &&
                    !"turn_left".equals(mode) && !"turn_right".equals(mode) &&
                    !"look_up".equals(mode) && !"look_down".equals(mode) &&
                    !"jump".equals(mode) && !"sprint".equals(mode) && !"sneak".equals(mode)) return;
                if (ticks < 1 || ticks > 8) return;
                float motionX = extras.getFloat("motion_x", 0f);
                float motionY = extras.getFloat("motion_y", 0f);
                if (!Float.isFinite(motionX) || !Float.isFinite(motionY) ||
                        Math.abs(motionX) > 1f || Math.abs(motionY) > 1f) return;
                command.put("confirmed", true).put("mode", mode).put("ticks", ticks)
                        .put("motionX", motionX).put("motionY", motionY)
                        .put("jump", extras.getBoolean("jump", false))
                        .put("sprint", extras.getBoolean("sprint", false))
                        .put("sneak", extras.getBoolean("sneak", false));
            }
            if ("experimental_break".equals(action)) {
                String source = extras.getString("block_position", "").trim();
                String[] coordinates = source.split(",", -1);
                if(coordinates.length!=3)return;
                int bx,by,bz;
                try {
                    bx=Integer.parseInt(coordinates[0].trim());
                    by=Integer.parseInt(coordinates[1].trim());
                    bz=Integer.parseInt(coordinates[2].trim());
                } catch(NumberFormatException invalid){return;}
                if(Math.abs((long)bx)>30000000 || Math.abs((long)bz)>30000000 ||
                    by<-256 || by>512)return;
                command.put("position", new JSONObject().put("x",bx).put("y",by).put("z",bz));
            }
            if ("verified_step".equals(action) || "autonomy_follow".equals(action) ||
                "follow_player".equals(action) || "agent_start".equals(action) ||
                "learning_start".equals(action) || "learning_propose".equals(action) ||
                "learning_autopilot_start".equals(action) || "odyssey_observe".equals(action) ||
                "experimental_break".equals(action) || "nemotron_review".equals(action))
                command.put("confirmed", true);
            Files.write(temporary, command.toString().getBytes(StandardCharsets.UTF_8),
                    StandardOpenOption.CREATE_NEW, StandardOpenOption.WRITE);
            Files.move(temporary, inbox, StandardCopyOption.ATOMIC_MOVE);
            result.putString("request_id", requestId);
            result.putBoolean("accepted", true);
            result.putString("queue_stage", "queued_for_runtime");
        } catch (Exception ignored) {
            // Command is rejected or the session already ended. Never send account data.
        } finally {
            try { Files.deleteIfExists(temporary); } catch (IOException ignored) {}
        }
    }

    @Override public String getType(Uri uri) { return null; }
    @Override public Cursor query(Uri u, String[] p, String s, String[] a, String o) { throw new UnsupportedOperationException(); }
    @Override public Uri insert(Uri u, ContentValues v) { throw new UnsupportedOperationException(); }
    @Override public int delete(Uri u, String s, String[] a) { throw new UnsupportedOperationException(); }
    @Override public int update(Uri u, ContentValues v, String s, String[] a) { throw new UnsupportedOperationException(); }
}
