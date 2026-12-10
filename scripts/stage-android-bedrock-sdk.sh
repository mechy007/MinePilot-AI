#!/usr/bin/env bash
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
destination="$root/android/app/build/node-smoke/sdk"
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT

npm --prefix "$root" run build
npm install --prefix "$temp" --no-save --ignore-scripts --omit=optional bedrock-protocol@3.61.0 minecraft-data@3.119.0 prismarine-auth@3.1.1 nethernet@1.1.2
node "$root/scripts/bedrock-protocol-wire-contract.cjs" "$temp/node_modules/bedrock-protocol"
# Live responses report expires_in in seconds. In 3.1.1 the live cache adds
# that value directly to Date.now(), which expires a one-hour token in 3.6 seconds.
node - "$temp/node_modules/prismarine-auth/src/TokenManagers/LiveTokenManager.js" <<'JS'
const fs = require('node:fs');
const file = process.argv[2];
const source = fs.readFileSync(file, 'utf8');
const old = 'token.obtainedOn + token.expires_in';
if (source.split(old).length !== 3) {
  throw new Error('Review the live token lifetime patch for this SDK version');
}
fs.writeFileSync(file, source.replaceAll(old, 'token.obtainedOn + Number(token.expires_in) * 1000'));
JS
node "$root/scripts/stage-android-bedrock-sdk.mjs" "$temp" 1.26.60
# Bedrock 1.26.60 block-state hashes, collision boxes and friction are pinned
# to the audited bedboo data commit. Verify Git blob IDs before bundling.
bedrock_data="$temp/bedrock-physics-data"
mkdir -p "$bedrock_data"
bedboo_commit=1d8d2ae4e7b5c062f71a6373b7aede65d6810bb9
fetch_bedrock_data() {
  local name="$1" expected="$2"
  local file="$bedrock_data/$name.json.gz"
  curl --fail --location --silent --show-error --retry 2 --max-time 45 \
    "https://raw.githubusercontent.com/LiteLDev/bedboo/$bedboo_commit/packages/bedrock-data/data/1.26.60/$name.json.gz" \
    -o "$file"
  local actual
  actual=$(git hash-object "$file")
  [[ "$actual" == "$expected" ]] || { echo "Bedrock physics data hash mismatch: $name" >&2; exit 1; }
}
fetch_bedrock_data blockCollisionShapes f1f8e751b8a428383761e2c43820f7d21f3810f2
fetch_bedrock_data blockStates 7fc6af1ca5d2ee3536bb62cfafd1acae8d554d37
fetch_bedrock_data blocks 8c7958734d735aeab060dbb0654efd77f9100ab8
# Surface the pinned SDK's join stages without forwarding private session data.
# Publishing the bot's own Xbox activity is optional for joining a host.
node - "$temp/node_modules" <<'JS'
const fs = require('node:fs');
const path = require('node:path');
function patch(relativePath, replacements) {
  const file = path.join(process.argv[2], relativePath);
  let source = fs.readFileSync(file, 'utf8');
  for (const [from, to] of replacements) {
    if (source.split(from).length !== 2) throw new Error(`Review join patch for ${relativePath}`);
    source = source.replace(from, to);
  }
  fs.writeFileSync(file, source);
}
patch('bedrock-protocol/src/client/auth.js', [
  ['  const session = await xbox.joinSession(world.sessionRef.name, requestOptions)',
    "  client.emit('minepilot_join_step', 'xbox_membership')\n  const session = await xbox.joinSession(world.sessionRef.name, requestOptions)"],
  ['  const networkId = session.current.properties?.custom?.SupportedConnections?.find(e => e.NetherNetId)?.NetherNetId',
    "  client.emit('minepilot_join_step', 'world_transport')\n  const networkId = session.current.properties?.custom?.SupportedConnections?.find(e => e.NetherNetId)?.NetherNetId"],
  ['  await session.setActivity()\n  options.nethernet.networkId = BigInt(networkId)',
    '  options.nethernet.networkId = BigInt(networkId)']
]);
patch('bedrock-protocol/src/client.js', [
  ['this.connection.nethernet.signalHandler = this.nethernet.signalling.write.bind(this.nethernet.signalling)',
    `this.connection.nethernet.signalHandler = signal => {
          this.nethernet.signalling.write(signal)
          if (signal.type === 'CONNECTREQUEST') this.emit('minepilot_join_trace', 'offer_sent')
        }`],
  ['if (!this._closed) return this.connection.nethernet.handleSignal(signal)',
    `if (!this._closed) {
              if (signal.type === 'CONNECTRESPONSE' && this.connection.nethernet.isExpectedSignal(signal)) {
                this.emit('minepilot_join_trace', 'answer_received')
              }
              return this.connection.nethernet.handleSignal(signal)
            }`],
  ['    this.connection.onConnected = () => {',
    `    this.connection.onConnected = () => {
      if (this.options.transport === 'nethernet' && this.options.nethernet.signalling === 'services') {
        this.emit('minepilot_join_trace', 'peer_connected')
      }`],
  ['new NethernetClient({ networkId, host: this.options.host, webrtcBackend: this.options.nethernet.webrtcBackend })',
    'new NethernetClient({ ...this.options.nethernet, networkId, host: this.options.host })'],
  ['        const { NethernetSignal } = require(\'./nethernet/signalling\')',
    "        this.emit('minepilot_join_step', 'nethernet_signalling')\n        const { NethernetSignal } = require('./nethernet/signalling')"],
  ['.then(() => { if (!this._closed) this._connect(sessionData) })',
    ".then(() => {\n            if (this._closed) return\n            this.emit('minepilot_join_step', 'nethernet_peer')\n            this._connect(sessionData)\n          })"],
  ['    this.connection.onCloseConnection = (reason) => {',
    `    this.connection.onCloseConnection = (reason) => {
      if (!this._closed && this.status === ClientStatus.Disconnected &&
          this.options.transport === 'nethernet' && this.options.nethernet.signalling === 'services') {
        const code = typeof reason === 'string' && /^connecterror:(\\d{1,3})$/.exec(reason)
        return this.onConnectionError(Object.assign(new Error('NetherNet peer closed'), {
          nethernetCode: code ? Number(code[1]) : undefined
        }))
      }`]
]);
patch('bedrock-protocol/src/nethernet/index.js', [
  ['{ webrtcBackend: options.webrtcBackend }', `{
        webrtcBackend: options.webrtcBackend,
        responseTimeoutMs: options.responseTimeoutMs,
        inactivityTimeoutMs: options.inactivityTimeoutMs
      }`]
]);
// Werift gathers local candidates into its offer. Sending those candidates
// separately before the offer can reach a host that has no peer to apply them to.
patch('nethernet/src/client.js', [
  ['    rtcConnection.onicecandidate = (event) => {\n      if (event.candidate && isCurrent()) {',
    '    let offerSent = false\n    rtcConnection.onicecandidate = (event) => {\n      if (event.candidate && isCurrent() && (!this._externalSignaling || offerSent)) {'],
  ['new SignalStructure(SignalType.ConnectRequest, this.connectionId, sdp, this.serverNetworkId)\n      )',
    'new SignalStructure(SignalType.ConnectRequest, this.connectionId, sdp, this.serverNetworkId)\n      )\n      offerSent = true']
]);
// Xbox friend-world JSON-RPC addressing has two IDs: PmsgId routes the outer
// message, and NetherNetId identifies the peer in the inner WebRTC exchange.
patch('bedrock-protocol/src/client/auth.js', [
  ['  // Select the connection that advertises a NetherNet id. The ConnectionType value for NetherNet is not stable across\n  // client versions (a live 1.26.51 host advertises 7, this code assumed 3), so match on the NetherNetId itself.\n',
    ''],
  ["  const networkId = session.current.properties?.custom?.SupportedConnections?.find(e => e.NetherNetId)?.NetherNetId\n\n  if (!networkId) throw Error('Couldn\\'t find a Nethernet ID to connect to.')\n\n  options.nethernet.networkId = BigInt(networkId)",
    `  const connections = session.current.properties?.custom?.SupportedConnections
  const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
  const networkId = (value, acceptsUuid) => {
    if (typeof value === 'number' && !Number.isSafeInteger(value)) return
    const text = String(value)
    if (/^[1-9][0-9]{0,19}$/.test(text) && BigInt(text) <= 18446744073709551615n) return BigInt(text)
    if (acceptsUuid && uuid.test(text)) return text.toLowerCase()
  }
  let legacy
  for (const connection of Array.isArray(connections) ? connections : []) {
    if (!connection) continue
    const type = String(connection.ConnectionType ?? '')
    if (type === '7') {
      const { PmsgId: playerId } = connection
      const id = networkId(connection.NetherNetId, true)
      if (id && typeof playerId === 'string' && uuid.test(playerId) && playerId !== '00000000-0000-0000-0000-000000000000') {
        options.nethernet.networkId = id
        options.nethernet._signallingProtocol = 'jsonrpc'
        options.nethernet._peerPlayerId = playerId.toLowerCase()
        return
      }
    } else if (type === '3' || type === '') {
      legacy ??= networkId(connection.NetherNetId ?? connection.WebRTCNetworkId, false)
    }
  }
  if (!legacy) throw Error("Couldn't find a Nethernet ID to connect to.")
  options.nethernet.networkId = legacy`]
]);
patch('bedrock-protocol/src/client.js', [
  ['{ protocol: this.options.nethernet._signallingProtocol, host: this.options.nethernet._signallingHost, timeout: this.options.nethernet.signallingConnectTimeout }',
    `{
            protocol: this.options.nethernet._signallingProtocol,
            host: this.options.nethernet._signallingHost,
            timeout: this.options.nethernet.signallingConnectTimeout,
            peerPlayerId: this.options.nethernet._peerPlayerId
          }`]
]);
patch('bedrock-protocol/src/nethernet/signalling.js', [
  ['    this.host = options.host || null', '    this.host = options.host || null\n    this.peerPlayerId = options.peerPlayerId'],
  ['parseJsonRpcReceiveItem(item)', 'parseJsonRpcReceiveItem(item, this.peerPlayerId)'],
  ['encodeSignal(signal, this.networkId, this._protocol, randomUUID(), randomUUID())',
    'encodeSignal(signal, this.networkId, this._protocol, randomUUID(), randomUUID(), this.peerPlayerId)']
]);
patch('bedrock-protocol/src/nethernet/signallingCodec.js', [
  ['function parseJsonRpcReceiveItem (item) {', 'function parseJsonRpcReceiveItem (item, peerPlayerId) {'],
  ['  const networkId = item.From || item.from || item.fromPlayerId || signal.networkId',
    `  const from = item.From || item.from || item.fromPlayerId
  if (peerPlayerId) {
    if (typeof from !== 'string' || from.toLowerCase() !== peerPlayerId) return null
    // Keep the inner ID so the NetherNet client can validate the peer and connection.
    if (signal.networkId) signal.networkId = signal.networkId.toLowerCase()
    return signal
  }
  const networkId = from || signal.networkId`],
  ['function encodeSignal (signal, networkId, protocol, id, messageId) {',
    'function encodeSignal (signal, networkId, protocol, id, messageId, peerPlayerId) {'],
  ['toPlayerId: String(signal.networkId)', 'toPlayerId: peerPlayerId ?? String(signal.networkId)']
]);
// The host issues an account-specific login nonce through the joined Xbox session.
patch('bedrock-protocol/src/client/auth.js', [
  ['async function worldAuthenticate (client, options) {',
    `async function applyWorldNonce (client, options, session, xuid, parentSignal) {
  client.emit('minepilot_join_step', 'world_nonce')
  const deadline = AbortSignal.timeout(12000)
  const signal = AbortSignal.any([parentSignal, deadline])
  let document = session.current
  try {
    for (;;) {
      signal.throwIfAborted()
      const nonce = document?.properties?.custom?.nonces?.[xuid]
      if (typeof nonce === 'string' && /^[0-9a-f]{1,256}$/i.test(nonce)) {
        options.skinData = { ...options.skinData, Nonce: nonce }
        return
      }
      await require('node:timers/promises').setTimeout(1000, undefined, { signal })
      document = await session.get({ signal })
    }
  } catch (error) {
    parentSignal.throwIfAborted()
    if (deadline.aborted) throw new Error('Xbox world login nonce unavailable')
    throw error
  }
}

async function worldAuthenticate (client, options) {`],
  ['        options.nethernet._peerPlayerId = playerId.toLowerCase()\n        return',
    '        options.nethernet._peerPlayerId = playerId.toLowerCase()\n        await applyWorldNonce(client, options, session, profile.xuid, controller.signal)\n        return'],
  ['  options.nethernet.networkId = legacy',
    `  options.nethernet.networkId = legacy
  if (session.current.properties?.custom?.nonces != null) {
    await applyWorldNonce(client, options, session, profile.xuid, controller.signal)
  }`]
]);
JS
data_notice="$temp/node_modules/minecraft-data/minecraft-data/README.md"
curl --fail --location --silent --show-error --retry 2 --max-time 45 \
    'https://raw.githubusercontent.com/PrismarineJS/minecraft-data/bd8b5c6048e5af9694374b83f25f5b4aade619cc/README.md' \
    -o "$data_notice"
echo "70458c05b33622a05e4e2bbc5811f6221e4085003db25292ef122e0c830397a1  $data_notice" | sha256sum --check -
cp "$root/scripts/android-node-bedrock-smoke.cjs" "$temp/node-smoke.cjs"
cp "$root/scripts/android-xbox-auth-probe.cjs" "$temp/xbox-auth-probe.cjs"
# The session module uses the source filename; preserve it in the packaged runtime too.
cp "$temp/xbox-auth-probe.cjs" "$temp/android-xbox-auth-probe.cjs"
cp "$root/scripts/android-friend-world-session.cjs" "$temp/friend-world-session.cjs"
cp "$root/scripts/android-friend-world-join.cjs" "$temp/android-friend-world-join.cjs"
# The staged contract test imports the source filename; keep that alias beside it.
cp "$temp/friend-world-session.cjs" "$temp/android-friend-world-session.cjs"
cp "$root/scripts/bedrock-gameplay-bridge.cjs" "$temp/bedrock-gameplay-bridge.cjs"
cp "$root/scripts/bedrock-nemotron-client.cjs" "$temp/bedrock-nemotron-client.cjs"
cp "$root/scripts/bedrock-nemotron-strategic-planner.cjs" "$temp/bedrock-nemotron-strategic-planner.cjs"
cp "$root/scripts/bedrock-mission-coordinator.cjs" "$temp/bedrock-mission-coordinator.cjs"
cp "$root/scripts/bedrock-action-time-manager.cjs" "$temp/bedrock-action-time-manager.cjs"
cp "$root/scripts/bedrock-stack-request-manager.cjs" "$temp/bedrock-stack-request-manager.cjs"
cp "$root/scripts/bedrock-recipe-catalog.cjs" "$temp/bedrock-recipe-catalog.cjs"
cp "$root/scripts/bedrock-gameplay-transaction-suite.cjs" "$temp/bedrock-gameplay-transaction-suite.cjs"
cp "$root/scripts/bedrock-container-sessions.cjs" "$temp/bedrock-container-sessions.cjs"
cp "$root/scripts/bedrock-container-open.cjs" "$temp/bedrock-container-open.cjs"
cp "$root/scripts/bedrock-survival-placement.cjs" "$temp/bedrock-survival-placement.cjs"
cp "$root/scripts/bedrock-inventory-ledger.cjs" "$temp/bedrock-inventory-ledger.cjs"
cp "$root/scripts/bedrock-movement-controller.cjs" "$temp/bedrock-movement-controller.cjs"
cp "$root/scripts/bedrock-movement-recovery.cjs" "$temp/bedrock-movement-recovery.cjs"
cp "$root/scripts/bedrock-local-path.cjs" "$temp/bedrock-local-path.cjs"
cp "$root/scripts/bedrock-collision-data.cjs" "$temp/bedrock-collision-data.cjs"
mkdir -p "$temp/vendor/bedboo-physics"
cp -R "$root/vendor/bedboo-physics/lib" "$temp/vendor/bedboo-physics/lib"
cp "$root/vendor/bedboo-physics/COPYING" "$temp/vendor/bedboo-physics/COPYING"
cp "$root/vendor/bedboo-physics/COPYING.LESSER" "$temp/vendor/bedboo-physics/COPYING.LESSER"
cp "$root/vendor/bedboo-physics/NOTICE.md" "$temp/vendor/bedboo-physics/NOTICE.md"
cp "$root/vendor/bedboo-physics/BEDROCK-DATA-NOTICE.md" "$temp/vendor/bedboo-physics/BEDROCK-DATA-NOTICE.md"
cp "$root/scripts/bedrock-terrain-cache.cjs" "$temp/bedrock-terrain-cache.cjs"
cp "$root/scripts/bedrock-terrain-check.cjs" "$temp/bedrock-terrain-check.cjs"
cp "$root/scripts/bedrock-runtime-registry.cjs" "$temp/bedrock-runtime-registry.cjs"
cp "$root/scripts/bedrock-vanilla-12660-states.json" "$temp/bedrock-vanilla-12660-states.json"
cp "$root/scripts/bedrock-vanilla-12660-hashed-states.json" "$temp/bedrock-vanilla-12660-hashed-states.json"
cp "$root/scripts/bedrock-local-path.cjs" "$temp/bedrock-local-path.cjs"
cp "$root/scripts/bedrock-autonomy-runner.cjs" "$temp/bedrock-autonomy-runner.cjs"
cp "$root/scripts/bedrock-block-break.cjs" "$temp/bedrock-block-break.cjs"
cp "$root/scripts/bedrock-life-senses.cjs" "$temp/bedrock-life-senses.cjs"
cp "$root/scripts/bedrock-intelligence-core.cjs" "$temp/bedrock-intelligence-core.cjs"
cp "$root/scripts/bedrock-gameplay-agent.cjs" "$temp/bedrock-gameplay-agent.cjs"
cp "$root/scripts/bedrock-addon-feature-adaptation.cjs" "$temp/bedrock-addon-feature-adaptation.cjs"
cp "$root/scripts/bedrock-addon-command-compatibility.cjs" "$temp/bedrock-addon-command-compatibility.cjs"
cp "$root/scripts/bedrock-skill-manifest.cjs" "$temp/bedrock-skill-manifest.cjs"
cp "$root/scripts/bedrock-native-skill-system.cjs" "$temp/bedrock-native-skill-system.cjs"
cp "$root/scripts/bedrock-resource-progression.cjs" "$temp/bedrock-resource-progression.cjs"
cp "$root/scripts/bedrock-skill-coordinator.cjs" "$temp/bedrock-skill-coordinator.cjs"
cp "$root/scripts/bedrock-skill-progression.cjs" "$temp/bedrock-skill-progression.cjs"
cp "$root/scripts/bedrock-block-placement.cjs" "$temp/bedrock-block-placement.cjs"
cp "$root/scripts/bedrock-open-world-skills.cjs" "$temp/bedrock-open-world-skills.cjs"
cp "$root/scripts/bedrock-skill-ecosystem.cjs" "$temp/bedrock-skill-ecosystem.cjs"
cp "$root/scripts/bedrock-odyssey-skill-library.cjs" "$temp/bedrock-odyssey-skill-library.cjs"
cp "$root/scripts/bedrock-odyssey-bedrock-adapter.cjs" "$temp/bedrock-odyssey-bedrock-adapter.cjs"
cp "$root/scripts/bedrock-odyssey-observation-executor.cjs" "$temp/bedrock-odyssey-observation-executor.cjs"
cp "$root/scripts/bedrock-odyssey-craft-workflow.cjs" "$temp/bedrock-odyssey-craft-workflow.cjs"
cp "$root/scripts/bedrock-odyssey-execution-engine.cjs" "$temp/bedrock-odyssey-execution-engine.cjs"
cp "$root/scripts/bedrock-odyssey-dependency-engine.cjs" "$temp/bedrock-odyssey-dependency-engine.cjs"
cp "$root/scripts/bedrock-odyssey-skill-catalog.json" "$temp/bedrock-odyssey-skill-catalog.json"
cp "$root/scripts/bedrock-odyssey-native-integration.cjs" "$temp/bedrock-odyssey-native-integration.cjs"
cp "$root/scripts/bedrock-first-person-scene.cjs" "$temp/bedrock-first-person-scene.cjs"
# Preserve the modular runtime's relative imports inside the flattened APK bundle.
mkdir -p "$temp/runtime" "$temp/vendor"
cp -R "$root/scripts/runtime/bedrock" "$temp/runtime/bedrock"
cp -R "$root/vendor/bedboo-agent" "$temp/vendor/bedboo-agent"
# Keep original TypeScript gameplay modules as ESM with their relative imports.
# This folder is staged inside the SAME Node Bedrock session bundle.
mkdir -p "$temp/gameplay"
cp "$root/dist/src/gameplay/navigation-authority.js" "$temp/gameplay/navigation-authority.js"
cp "$root/dist/src/gameplay/companion-engine.js" "$temp/gameplay/companion-engine.js"
cp "$root/dist/src/gameplay/layer-one.js" "$temp/gameplay/layer-one.js"
cp "$root/dist/src/gameplay/layer-two.js" "$temp/gameplay/layer-two.js"
cp "$root/dist/src/gameplay/layer-three.js" "$temp/gameplay/layer-three.js"
cp "$root/dist/src/gameplay/layer-four.js" "$temp/gameplay/layer-four.js"
cp "$root/dist/src/gameplay/layer-five.js" "$temp/gameplay/layer-five.js"
cp "$root/dist/src/gameplay/layer-six.js" "$temp/gameplay/layer-six.js"
cp "$root/dist/src/gameplay/layer-seven.js" "$temp/gameplay/layer-seven.js"
cp "$root/dist/src/gameplay/companion-skill-policy.js" "$temp/gameplay/companion-skill-policy.js"
cp "$root/dist/src/gameplay/layer-eight.js" "$temp/gameplay/layer-eight.js"
cp "$root/dist/src/gameplay/addon-navigation.js" "$temp/gameplay/addon-navigation.js"
printf '{"type":"module"}\n' > "$temp/gameplay/package.json"
cp "$root/dist/src/connection/prismarine-world-client.js" "$temp/prismarine-world-client.mjs"
cp "$root/dist/src/core/bot-awareness.js" "$temp/bot-awareness.mjs"
cp "$root/scripts/android-friend-world-session.test.cjs" "$temp/friend-world-session.test.cjs"
cp "$root/scripts/android-friend-world-join.test.cjs" "$temp/friend-world-join.test.cjs"
cp "$root/scripts/bedrock-gameplay-bridge.test.cjs" "$temp/bedrock-gameplay-bridge.test.cjs"
cp "$root/scripts/bedrock-nemotron.test.cjs" "$temp/bedrock-nemotron.test.cjs"
cp "$root/scripts/bedrock-mission-coordinator.test.cjs" "$temp/bedrock-mission-coordinator.test.cjs"
cp "$root/scripts/bedrock-action-time-manager.test.cjs" "$temp/bedrock-action-time-manager.test.cjs"
cp "$root/scripts/bedrock-manual-terrain.test.cjs" "$temp/bedrock-manual-terrain.test.cjs"
cp "$root/scripts/bedrock-terrain-check.test.cjs" "$temp/bedrock-terrain-check.test.cjs"
cp "$root/scripts/bedrock-stack-request-manager.test.cjs" "$temp/bedrock-stack-request-manager.test.cjs"
cp "$root/scripts/bedrock-gameplay-transaction-suite.test.cjs" "$temp/bedrock-gameplay-transaction-suite.test.cjs"
cp "$root/scripts/bedrock-container-sessions.test.cjs" "$temp/bedrock-container-sessions.test.cjs"
cp "$root/scripts/bedrock-container-open.test.cjs" "$temp/bedrock-container-open.test.cjs"
cp "$root/scripts/bedrock-survival-placement.test.cjs" "$temp/bedrock-survival-placement.test.cjs"
cp "$root/scripts/bedrock-inventory-ledger.test.cjs" "$temp/bedrock-inventory-ledger.test.cjs"
cp "$root/scripts/bedrock-recipe-catalog.test.cjs" "$temp/bedrock-recipe-catalog.test.cjs"
cp "$root/scripts/bedrock-skill-ecosystem.test.cjs" "$temp/bedrock-skill-ecosystem.test.cjs"
cp "$root/scripts/bedrock-block-placement.test.cjs" "$temp/bedrock-block-placement.test.cjs"

python3 - "$temp" <<'PY'
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
import sys

runtime = Path(sys.argv[1])
zip_path = runtime / "bedrock-sdk.zip"
with ZipFile(zip_path, "w", ZIP_DEFLATED) as archive:
    for entrypoint in (
        "node-smoke.cjs", "xbox-auth-probe.cjs", "android-xbox-auth-probe.cjs", "friend-world-session.cjs", "android-friend-world-join.cjs",
        "bedrock-gameplay-bridge.cjs", "bedrock-nemotron-client.cjs", "bedrock-nemotron-strategic-planner.cjs", "bedrock-mission-coordinator.cjs", "bedrock-action-time-manager.cjs", "bedrock-movement-controller.cjs", "bedrock-movement-recovery.cjs", "bedrock-local-path.cjs", "bedrock-collision-data.cjs",
        "bedrock-terrain-cache.cjs", "bedrock-terrain-check.cjs", "bedrock-runtime-registry.cjs",
        "bedrock-vanilla-12660-states.json", "bedrock-vanilla-12660-hashed-states.json",
        "bedrock-autonomy-runner.cjs",
        "bedrock-block-break.cjs", "bedrock-life-senses.cjs", "bedrock-intelligence-core.cjs", "bedrock-gameplay-agent.cjs", "bedrock-addon-feature-adaptation.cjs", "bedrock-addon-command-compatibility.cjs", "bedrock-skill-manifest.cjs", "bedrock-native-skill-system.cjs", "bedrock-resource-progression.cjs", "bedrock-skill-progression.cjs", "bedrock-skill-coordinator.cjs", "bedrock-block-placement.cjs", "bedrock-open-world-skills.cjs", "bedrock-skill-ecosystem.cjs", "bedrock-odyssey-skill-library.cjs", "bedrock-odyssey-bedrock-adapter.cjs", "bedrock-odyssey-skill-catalog.json", "bedrock-odyssey-observation-executor.cjs", "bedrock-odyssey-craft-workflow.cjs", "bedrock-odyssey-execution-engine.cjs", "bedrock-odyssey-dependency-engine.cjs", "bedrock-odyssey-native-integration.cjs", "bedrock-stack-request-manager.cjs", "bedrock-inventory-ledger.cjs", "bedrock-gameplay-transaction-suite.cjs", "bedrock-container-sessions.cjs", "bedrock-container-open.cjs", "bedrock-survival-placement.cjs", "bedrock-recipe-catalog.cjs", "bedrock-first-person-scene.cjs",
        "prismarine-world-client.mjs", "bot-awareness.mjs",
    ):
        archive.write(runtime / entrypoint, entrypoint)
    for source in sorted((runtime / "vendor" / "bedboo-physics").rglob("*")):
        if source.is_file():
            archive.write(source, source.relative_to(runtime))
    for source in sorted((runtime / "vendor" / "bedboo-agent").rglob("*")):
        if source.is_file():
            archive.write(source, source.relative_to(runtime))
    for source in sorted((runtime / "runtime" / "bedrock").rglob("*")):
        if source.is_file():
            archive.write(source, source.relative_to(runtime))
    for source in sorted((runtime / "bedrock-physics-data").rglob("*")):
        if source.is_file():
            archive.write(source, source.relative_to(runtime))
    for source in sorted((runtime / "gameplay").rglob("*")):
        if source.is_file():
            archive.write(source, source.relative_to(runtime))
    for source in sorted((runtime / "node_modules").rglob("*")):
        if source.is_file() and not source.is_symlink():
            if source.suffix == ".node":
                raise ValueError(f"Unexpected native Node addon: {source.relative_to(runtime)}")
            archive.write(source, source.relative_to(runtime))

with ZipFile(zip_path) as archive:
    required = {
        "android-xbox-auth-probe.cjs", "android-friend-world-join.cjs", "bedrock-gameplay-bridge.cjs", "bedrock-nemotron-client.cjs", "bedrock-nemotron-strategic-planner.cjs", "bedrock-mission-coordinator.cjs", "bedrock-action-time-manager.cjs", "bedrock-terrain-check.cjs",
        "bedrock-skill-progression.cjs", "bedrock-skill-ecosystem.cjs", "bedrock-addon-feature-adaptation.cjs", "bedrock-addon-command-compatibility.cjs", "bedrock-skill-coordinator.cjs", "bedrock-resource-progression.cjs", "bedrock-gameplay-transaction-suite.cjs", "bedrock-container-sessions.cjs", "bedrock-container-open.cjs", "bedrock-survival-placement.cjs", "bedrock-odyssey-native-integration.cjs", "bedrock-odyssey-craft-workflow.cjs", "bedrock-odyssey-execution-engine.cjs", "bedrock-odyssey-dependency-engine.cjs", "bedrock-movement-recovery.cjs", "bedrock-local-path.cjs",
        "runtime/bedrock/index.cjs",
        "runtime/bedrock/events/event-bus.cjs",
        "runtime/bedrock/adapters/packet-normalizer.cjs",
        "runtime/bedrock/world/knowledge-store.cjs",
        "runtime/bedrock/registry/adapter.cjs",
        "runtime/bedrock/navigation/voxel.cjs",
        "runtime/bedrock/navigation/goals.cjs",
        "runtime/bedrock/plugins/registry.cjs",
        "runtime/bedrock/protocol/differential.cjs",
        "runtime/bedrock/sources/catalog.cjs",
        "runtime/bedrock/tests/platform-integration.test.cjs",
        "runtime/bedrock/actions/envelope.cjs",
        "runtime/bedrock/actions/outcomes.cjs",
        "runtime/bedrock/inventory/containers.cjs",
        "runtime/bedrock/navigation/astar.cjs",
        "runtime/bedrock/planning/goap.cjs",
        "runtime/bedrock/planning/obtain.cjs",
        "runtime/bedrock/safety/policy.cjs",
        "runtime/bedrock/tasks/runner.cjs",
        "runtime/bedrock/learning/curriculum.cjs",
        "runtime/bedrock/diagnostics/recorder.cjs",
        "vendor/bedboo-agent/planner.cjs",
        "vendor/bedboo-agent/COPYING",
        "vendor/bedboo-agent/COPYING.LESSER",
        "vendor/bedboo-agent/NOTICE.md",
    }
    missing = required.difference(archive.namelist())
    if missing:
        raise SystemExit(f"Android Bedrock SDK archive missing required modules: {sorted(missing)}")
    archive.extractall(runtime / "verify")
PY
mv "$temp/node_modules" "$temp/installed-modules"

node "$temp/verify/node-smoke.cjs"
node - "$temp/verify" <<'JS'
const path=require('node:path');
const assert=require('node:assert/strict');
const runtime=process.argv[2];
const {createVanillaRuntimeRegistry}=require(path.join(runtime,'bedrock-runtime-registry.cjs'));
const numeric=createVanillaRuntimeRegistry({engine:'1.26.60',block_network_ids_are_hashes:false,block_properties:[]});
assert.ok(numeric instanceof Map,'numeric runtime block registry loads from bundled collision data');
assert.equal(numeric.size,23960);
assert.equal(numeric.get(18894)?.name,'minecraft:air');
assert.equal(numeric.get(3317)?.name,'minecraft:stone');
const hashed=createVanillaRuntimeRegistry({engine:'1.26.60',block_network_ids_are_hashes:true,block_properties:[]});
assert.ok(hashed instanceof Map,'hashed runtime block registry loads from bundled collision data');
assert.equal(hashed.size,23960);
assert.equal(hashed.get((-2144268767) >>> 0)?.name,'minecraft:stone');
assert.equal(hashed.get((-604749536) >>> 0)?.name,'minecraft:air');
const numeric266=createVanillaRuntimeRegistry({engine:'1.26.66',block_network_ids_are_hashes:false,block_properties:[]});
const hashed266=createVanillaRuntimeRegistry({engine:'1.26.66',block_network_ids_are_hashes:true,block_properties:[]});
assert.equal(numeric266?.size,23960);
assert.equal(hashed266?.size,23960);
console.log('Verified complete numeric and hashed Bedrock runtime block-state registries for protocol 2225');
JS
node - "$temp/verify" <<'JS'
const path = require('node:path');
const assert = require('node:assert/strict');
const root = process.argv[2];
const data = require(path.join(root, 'bedrock-collision-data.cjs')).loadBedrockCollisionData();
assert.equal(data.stateCount, 23960);
assert.equal(data.profilesByHash.size, data.stateCount);
assert.equal(data.profilesByStateId.size, data.stateCount);
assert.ok(data.blockCount > 1000);
assert.equal(data.registry.blocksByName.air.id, 0);
assert.equal(data.registry.blocksByName.stone.id, 1);
assert.equal(data.registry.blocksByName.ice.friction, 0.98);
assert.equal(data.registry.blocksByName.blue_ice.friction, 0.989);
assert.equal(data.registry.blocksByName.slime.friction, 0.8);
assert.equal(data.registry.blocksByName.stone.friction, 0.6);
assert.equal(data.profilesByHash.get((-604749536) >>> 0)?.name, 'air');
assert.equal(data.profilesByHash.get((-2144268767) >>> 0)?.name, 'stone');
assert.equal(data.profilesByStateId.get(18894)?.name, 'air');
assert.equal(data.profilesByStateId.get(3317)?.name, 'stone');
require(path.join(root, 'vendor/bedboo-physics/lib/physics'));
console.log('Verified Bedrock 1.26.60 collision geometry and physics engine');
JS
cp "$temp/friend-world-session.test.cjs" "$temp/verify/"
cp "$temp/friend-world-join.test.cjs" "$temp/verify/"
# Tests execute from verify/, so provide their expected source-module basename there too.
cp "$temp/friend-world-session.cjs" "$temp/verify/android-friend-world-session.cjs"
cp "$root/scripts/bedrock-movement-controller.test.cjs" "$temp/verify/"
cp "$root/scripts/bedrock-movement-recovery.test.cjs" "$temp/verify/"
cp "$root/scripts/bedrock-local-path.test.cjs" "$temp/verify/"
cp "$temp/bedrock-gameplay-bridge.test.cjs" "$temp/verify/"
cp "$temp/bedrock-nemotron.test.cjs" "$temp/verify/"
cp "$temp/bedrock-mission-coordinator.test.cjs" "$temp/verify/"
cp "$temp/bedrock-action-time-manager.test.cjs" "$temp/verify/"
cp "$temp/bedrock-manual-terrain.test.cjs" "$temp/verify/"
cp "$temp/bedrock-terrain-check.test.cjs" "$temp/verify/"
cp "$temp/bedrock-stack-request-manager.test.cjs" "$temp/verify/"
cp "$temp/bedrock-gameplay-transaction-suite.test.cjs" "$temp/verify/"
cp "$temp/bedrock-container-sessions.test.cjs" "$temp/verify/"
cp "$temp/bedrock-container-open.test.cjs" "$temp/verify/"
cp "$temp/bedrock-survival-placement.test.cjs" "$temp/verify/"
cp "$temp/bedrock-inventory-ledger.test.cjs" "$temp/verify/"
cp "$root/scripts/bedrock-autonomy-runtime.test.cjs" "$temp/verify/"
cp "$root/scripts/bedrock-block-break.test.cjs" "$temp/verify/"
cp "$root/scripts/bedrock-respawn-recovery.test.cjs" "$temp/verify/"
cp "$root/scripts/bedrock-life-senses.test.cjs" "$temp/verify/"
cp "$root/scripts/bedrock-intelligence-core.test.cjs" "$temp/verify/"
cp "$root/scripts/bedrock-gameplay-agent.test.cjs" "$temp/verify/"
cp "$root/scripts/bedrock-voyager-learning.test.cjs" "$temp/verify/"
cp "$root/scripts/bedrock-native-skill-system.test.cjs" "$temp/verify/"
cp "$root/scripts/bedrock-resource-progression.test.cjs" "$temp/verify/"
cp "$root/scripts/bedrock-skill-level-2.test.cjs" "$temp/verify/"
cp "$root/scripts/bedrock-block-placement.test.cjs" "$temp/verify/"
cp "$root/scripts/bedrock-odyssey-skill-library.test.cjs" "$temp/verify/"
cp "$root/scripts/bedrock-odyssey-bedrock-adapter.test.cjs" "$temp/verify/"
cp "$root/scripts/bedrock-odyssey-observation-executor.test.cjs" "$temp/verify/"
cp "$root/scripts/bedrock-odyssey-native-integration.test.cjs" "$temp/verify/"
cp "$root/scripts/bedrock-odyssey-craft-workflow.test.cjs" "$temp/verify/"
cp "$root/scripts/bedrock-odyssey-craft-workflow-bridge.test.cjs" "$temp/verify/"
cp "$root/scripts/bedrock-odyssey-execution-engine.test.cjs" "$temp/verify/"
cp "$root/scripts/bedrock-odyssey-dependency-engine.test.cjs" "$temp/verify/"
mkdir -p "$temp/android/app/src/main/assets"
cp "$root/android/app/src/main/assets/odyssey_native_skill_catalog.json" "$temp/android/app/src/main/assets/odyssey_native_skill_catalog.json"
cp "$root/scripts/bedrock-survival-mission.test.cjs" "$temp/verify/"
cp "$root/scripts/bedrock-first-person-scene.test.cjs" "$temp/verify/"
cp "$root/scripts/bedrock-recipe-catalog.test.cjs" "$temp/verify/"
cp "$root/scripts/bedrock-skill-ecosystem.test.cjs" "$temp/verify/"
cp "$root/scripts/bedrock-addon-feature-adaptation.test.cjs" "$temp/verify/"
cp "$root/scripts/bedrock-addon-command-compatibility.test.cjs" "$temp/verify/"
cp "$root/scripts/bedrock-skill-coordinator.test.cjs" "$temp/verify/"
mkdir -p "$destination"
cp "$temp/bedrock-sdk.zip" "$destination/bedrock-sdk.zip"

if [[ "${MINEPILOT_SKIP_SDK_CONTRACT_TESTS:-0}" != "1" ]]; then
  timeout --signal=TERM --kill-after=10s 180s node --test --test-concurrency=1 "$temp/verify/bedrock-action-time-manager.test.cjs" "$temp/verify/friend-world-join.test.cjs" "$temp/verify/friend-world-session.test.cjs" "$temp/verify/bedrock-movement-controller.test.cjs" "$temp/verify/bedrock-movement-recovery.test.cjs" "$temp/verify/bedrock-local-path.test.cjs" "$temp/verify/bedrock-gameplay-bridge.test.cjs" "$temp/verify/bedrock-nemotron.test.cjs" "$temp/verify/bedrock-mission-coordinator.test.cjs" "$temp/verify/bedrock-manual-terrain.test.cjs" "$temp/verify/bedrock-terrain-check.test.cjs" "$temp/verify/bedrock-autonomy-runtime.test.cjs" "$temp/verify/bedrock-block-break.test.cjs" "$temp/verify/bedrock-respawn-recovery.test.cjs" "$temp/verify/bedrock-life-senses.test.cjs" "$temp/verify/bedrock-intelligence-core.test.cjs" "$temp/verify/bedrock-gameplay-agent.test.cjs" "$temp/verify/bedrock-voyager-learning.test.cjs" "$temp/verify/bedrock-native-skill-system.test.cjs" "$temp/verify/bedrock-resource-progression.test.cjs" "$temp/verify/bedrock-skill-level-2.test.cjs" "$temp/verify/bedrock-block-placement.test.cjs" "$temp/verify/bedrock-odyssey-skill-library.test.cjs" "$temp/verify/bedrock-odyssey-bedrock-adapter.test.cjs" "$temp/verify/bedrock-odyssey-observation-executor.test.cjs" "$temp/verify/bedrock-odyssey-native-integration.test.cjs" "$temp/verify/bedrock-odyssey-craft-workflow.test.cjs" "$temp/verify/bedrock-odyssey-craft-workflow-bridge.test.cjs" "$temp/verify/bedrock-odyssey-execution-engine.test.cjs" "$temp/verify/bedrock-odyssey-dependency-engine.test.cjs" "$temp/verify/bedrock-stack-request-manager.test.cjs" "$temp/verify/bedrock-gameplay-transaction-suite.test.cjs" "$temp/verify/bedrock-container-sessions.test.cjs" "$temp/verify/bedrock-container-open.test.cjs" "$temp/verify/bedrock-survival-placement.test.cjs" "$temp/verify/bedrock-inventory-ledger.test.cjs" "$temp/verify/bedrock-survival-mission.test.cjs" "$temp/verify/bedrock-first-person-scene.test.cjs" "$temp/verify/bedrock-recipe-catalog.test.cjs" "$temp/verify/bedrock-skill-ecosystem.test.cjs" "$temp/verify/bedrock-skill-coordinator.test.cjs" "$temp/verify/bedrock-addon-feature-adaptation.test.cjs" "$temp/verify/bedrock-addon-command-compatibility.test.cjs"
else
  echo "Full SDK contract suite is scheduled in its own CI job."
fi
du -h "$destination/bedrock-sdk.zip"
