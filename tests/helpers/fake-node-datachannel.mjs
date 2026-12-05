// Test-only stand-in for the `node-datachannel` ESM entry.
//
// The recovery negotiation test resolves the real Connector peer against this
// module through a `module.registerHooks` resolve hook, so both real peers run
// over in-memory boundaries and no libdatachannel socket is created. Nothing
// here is production code and nothing here grants authority.

export const hooks = {
  /** SDP the fake Connector reports as its local offer. */
  connectorSdp: '',
  /** Fingerprint the fake Connector reports for the remote certificate. */
  browserDtls: '',
  /** Called with every channel the Connector peer creates. */
  onConnectorChannel: null,
  /** Delivers a Connector channel frame to the paired browser channel. */
  toBrowser: null,
}

class NativeDataChannel {
  #open = false
  #onOpen = null
  #onMessage = null
  #onClosed = null
  #onError = null
  constructor(label, options) {
    this.label = label
    this.options = options
  }
  isOpen() {
    return this.#open
  }
  bufferedAmount() {
    return 0
  }
  onOpen(callback) {
    this.#onOpen = callback
  }
  onMessage(callback) {
    this.#onMessage = callback
  }
  onClosed(callback) {
    this.#onClosed = callback
  }
  onError(callback) {
    this.#onError = callback
  }
  sendMessage(wire) {
    if (!this.#open) return false
    hooks.toBrowser?.(this, wire)
    return true
  }
  close() {
    this.#open = false
    this.#onClosed?.()
  }
  // Test-driven transitions.
  open() {
    this.#open = true
    this.#onOpen?.()
  }
  deliver(wire) {
    this.#onMessage?.(wire)
  }
  fail() {
    this.#open = false
    this.#onError?.()
  }
  remoteClose() {
    this.#open = false
    this.#onClosed?.()
  }
}

export class PeerConnection {
  #onGathering = null
  #onState = null
  #onDataChannel = null
  #onTrack = null
  #local = null
  #remote = null
  constructor(label, options) {
    this.label = label
    this.options = options
  }
  onGatheringStateChange(callback) {
    this.#onGathering = callback
  }
  onStateChange(callback) {
    this.#onState = callback
  }
  onDataChannel(callback) {
    this.#onDataChannel = callback
  }
  onTrack(callback) {
    this.#onTrack = callback
  }
  createDataChannel(label, options) {
    const channel = new NativeDataChannel(label, options)
    hooks.onConnectorChannel?.(channel)
    return channel
  }
  setLocalDescription(type) {
    this.#local = { type, sdp: hooks.connectorSdp }
    queueMicrotask(() => this.#onGathering?.('complete'))
  }
  localDescription() {
    return this.#local
  }
  setRemoteDescription(sdp, type) {
    this.#remote = { type, sdp }
  }
  remoteDescription() {
    return this.#remote
  }
  remoteFingerprint() {
    return { algorithm: 'sha-256', value: hooks.browserDtls }
  }
  close() {}
  /** Test-driven: an unexpected browser-created channel. */
  receiveFromBrowser(channel) {
    this.#onDataChannel?.(channel)
  }
}
