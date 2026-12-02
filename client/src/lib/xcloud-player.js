/* eslint-disable */
// @ts-nocheck
/*
 * Bundled from xbox-xcloud-player 1.0.0-beta7 (https://github.com/unknownskl/xbox-xcloud-player),
 * same author and MIT licence as xal-node. uuid replaced by crypto.randomUUID.
 *
 * The MIT License (MIT)
 * 
 * Copyright (c) 2023 UnknownSKL (Jim Kroon)
 * 
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 * 
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 * 
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __esm = (fn, res) => function __init() {
  return fn && (res = (0, fn[__getOwnPropNames(fn)[0]])(fn = 0)), res;
};
var __commonJS = (cb, mod) => function __require() {
  return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
};
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// dist/lib/channel.js
var require_channel = __commonJS({
  "dist/lib/channel.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var Channel = class {
      constructor(player) {
        this._player = player;
        this._dataChannel = this._player._peerConnection.createDataChannel(this.getChannelName(), this.getChannelConfig());
        this._dataChannel.onopen = this.onOpen.bind(this);
        this._dataChannel.onmessage = this.onMessage.bind(this);
        this._dataChannel.onclosing = this.onClosing.bind(this);
        this._dataChannel.onclose = this.onClose.bind(this);
        this._dataChannel.onerror = this.onError.bind(this);
      }
      // Channel config functions
      getChannelName() {
        return "channel";
      }
      getChannelConfig() {
        return {};
      }
      // Default channel functions
      onOpen(event) {
        console.log(this.getChannelName(), "Opening channel:", event);
      }
      onMessage(event) {
        console.log(this.getChannelName(), "Message channel:", event);
      }
      onClosing(event) {
        console.log(this.getChannelName(), "Closing channel:", event);
      }
      onClose(event) {
        console.log(this.getChannelName(), "Closed channel:", event);
      }
      onError(event) {
        console.log(this.getChannelName(), "Error channel:", event);
      }
      send(data) {
        if (this._dataChannel.readyState !== "open") {
          console.log("[" + this.getChannelName() + "] Tried to send data while channel is not open. readyState is:", this._dataChannel.readyState);
          return;
        }
        if (typeof data === "string") {
          data = new TextEncoder().encode(data);
        }
        return this._dataChannel.send(data);
      }
      getPlayer() {
        return this._player;
      }
      // Channel destroy function
      destroy() {
      }
    };
    exports.default = Channel;
  }
});

// dist/channel/chat.js
var require_chat = __commonJS({
  "dist/channel/chat.js"(exports) {
    "use strict";
    var __importDefault = exports && exports.__importDefault || function(mod) {
      return mod && mod.__esModule ? mod : { "default": mod };
    };
    Object.defineProperty(exports, "__esModule", { value: true });
    var channel_1 = __importDefault(require_channel());
    var ChatChannel = class extends channel_1.default {
      constructor(player) {
        super(player);
        this._micPermissions = "prompt";
        navigator.permissions.query({ name: "microphone" }).then((permissionStatus) => {
          this._micPermissions = permissionStatus.state;
          permissionStatus.onchange = () => {
            this._micPermissions = permissionStatus.state;
          };
        });
      }
      getChannelName() {
        return "chat";
      }
      getChannelConfig() {
        return {
          ordered: true,
          protocol: "chatV1"
        };
      }
      startMicrophone() {
        if (this._micPermissions === "denied") {
          alert("Microphone permissions are denied. Please enable them in your browser settings.");
          return;
        }
        if (this._micStream !== void 0) {
          console.log("Microphone already started. You need to stop it first by calling stopMicrophone()");
          return;
        }
        navigator.mediaDevices.getUserMedia({ audio: {
          channelCount: 1,
          sampleRate: 24e3
        } }).then((stream) => {
          if (this._micStream !== void 0) {
            return;
          }
          this._micStream = stream;
          this.getPlayer()._peerConnection.addTrack(stream.getAudioTracks()[0], stream);
          this.getPlayer().createOffer().then((offer) => {
            if (this.getPlayer()._sdpHandler) {
              this.getPlayer()._sdpHandler(offer);
            } else {
              console.log("No SDP handler set. Set an SDP Handler via player.setChatSdpHandler()");
            }
          });
        }).catch((err) => {
          alert(`Error connecting to microphone: ${err}`);
        });
      }
      stopMicrophone() {
        if (this._micStream === void 0) {
          return;
        }
        this._micStream.getTracks().forEach((track) => {
          track.stop();
        });
        this.getPlayer()._peerConnection.getSenders().forEach((sender) => {
          if (sender.track && sender.track.kind === "audio") {
            this.getPlayer()._peerConnection.removeTrack(sender);
          }
        });
        this._micStream = void 0;
      }
      destroy() {
      }
    };
    exports.default = ChatChannel;
  }
});

// dist/input/gamepad.js
var require_gamepad = __commonJS({
  "dist/input/gamepad.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var Gamepad2 = class _Gamepad {
      constructor(index, options = {}) {
        this._physicalGamepadId = -1;
        this._isFocused = true;
        this._gamepadOverride = {
          buttons: {}
        };
        this._options = {
          enable_keyboard: false,
          enable_gamepad: true,
          enable_vibration: true,
          keyboard_mapping: {
            "A": "Enter",
            "B": "Backspace",
            "X": "x",
            "Y": "y",
            "DPadUp": "ArrowUp",
            "DPadDown": "ArrowDown",
            "DPadLeft": "ArrowLeft",
            "DPadRight": "ArrowRight",
            "LeftShoulder": "[",
            "RightShoulder": "]",
            "LeftThumb": "l",
            "RightThumb": "r",
            "LeftTrigger": "-",
            "RightTrigger": "=",
            "Menu": "m",
            "View": "v",
            "Nexus": "n"
          },
          gamepad_mapping: {
            "A": "0",
            "B": "1",
            "X": "2",
            "Y": "3",
            "DPadUp": "12",
            "DPadDown": "13",
            "DPadLeft": "14",
            "DPadRight": "15",
            "LeftShoulder": "4",
            "RightShoulder": "5",
            "LeftThumb": "10",
            "RightThumb": "11",
            "LeftTrigger": "6",
            "RightTrigger": "7",
            "Menu": "9",
            "View": "8",
            "Nexus": "16"
          },
          gamepad_axes_mapping: {
            "LeftThumbXAxis": "0",
            "LeftThumbYAxis": "1",
            "RightThumbXAxis": "2",
            "RightThumbYAxis": "3"
          },
          gamepad_deadzone: 0.2,
          gamepad_force_capture: false
        };
        this._listener = {
          keyDown: this.onKeyDown.bind(this),
          keyUp: this.onKeyUp.bind(this),
          gamepadConnected: this.onGamepadConnected.bind(this),
          gamepadDisconnected: this.onGamepadDisconnected.bind(this),
          windowFocus: this.onWindowFocus.bind(this),
          windowBlur: this.onWindowBlur.bind(this)
        };
        this._index = index;
        this._options = {
          ...this._options,
          ...options
        };
      }
      attach(xCloudPlayer) {
        this._player = xCloudPlayer;
        this._player._channels.control.sendGamepadState(this._index, true, this);
        if (this._options.enable_keyboard === true) {
          window.addEventListener("keydown", this._listener.keyDown);
          window.addEventListener("keyup", this._listener.keyUp);
        }
        if (this._options.enable_gamepad === true) {
          window.addEventListener("gamepadconnected", this._listener.gamepadConnected);
          window.addEventListener("gamepaddisconnected", this._listener.gamepadDisconnected);
        }
        if (this._options.enable_gamepad === true && this._options.gamepad_force_capture === false) {
          window.addEventListener("blur", this._listener.windowBlur);
          window.addEventListener("focus", this._listener.windowFocus);
        }
        this.detectActiveGamepad();
      }
      detach() {
        if (this._player === void 0) {
          console.log("[Gamepad] Player is not attached. this._player is:", this._player);
          return;
        }
        this._player._channels.control.sendGamepadState(this._index, false);
        this._physicalGamepadId = -1;
        if (this._rumbleInterval !== void 0) {
          clearInterval(this._rumbleInterval);
        }
        if (this._options.enable_keyboard === true) {
          window.removeEventListener("keydown", this._listener.keyDown);
          window.removeEventListener("keyup", this._listener.keyUp);
        }
        if (this._options.enable_gamepad === true) {
          window.removeEventListener("gamepadconnected", this._listener.gamepadConnected);
          window.removeEventListener("gamepaddisconnected", this._listener.gamepadDisconnected);
        }
        if (this._options.enable_gamepad === true && this._options.gamepad_force_capture === false) {
          window.removeEventListener("blur", this._listener.windowBlur);
          window.removeEventListener("focus", this._listener.windowFocus);
        }
      }
      sendButtonState(button, value) {
        if (this._player === void 0) {
          console.log("[Gamepad] Player is not attached. this._player is:", this._player);
          return;
        }
        if (!(button in this.getDefaultFamepadFrame())) {
          console.log("[Gamepad] Invalid button:", button);
          return;
        }
        const buttonPreset = this.getDefaultFamepadFrame();
        buttonPreset.GamepadIndex = this._index;
        this._gamepadOverride.buttons[button] = value;
      }
      onKeyDown(event) {
        if (this._isFocused === false) {
          return;
        }
        for (const button in this._options.keyboard_mapping) {
          if (this._options.keyboard_mapping[button] === event.key) {
            this._gamepadOverride.buttons[button] = 1;
            event.preventDefault();
          }
        }
      }
      onKeyUp(event) {
        if (this._isFocused === false) {
          return;
        }
        for (const button in this._options.keyboard_mapping) {
          if (this._options.keyboard_mapping[button] === event.key) {
            this._gamepadOverride.buttons[button] = 0;
            event.preventDefault();
          }
        }
      }
      onWindowFocus() {
        this._isFocused = true;
      }
      onWindowBlur() {
        this._isFocused = false;
      }
      getDefaultFamepadFrame() {
        return {
          GamepadIndex: 0,
          Nexus: 0,
          Menu: 0,
          View: 0,
          A: 0,
          B: 0,
          X: 0,
          Y: 0,
          DPadUp: 0,
          DPadDown: 0,
          DPadLeft: 0,
          DPadRight: 0,
          LeftShoulder: 0,
          RightShoulder: 0,
          LeftThumb: 0,
          RightThumb: 0,
          LeftThumbXAxis: 0,
          LeftThumbYAxis: 0,
          RightThumbXAxis: 0,
          RightThumbYAxis: 0,
          LeftTrigger: 0,
          RightTrigger: 0
        };
      }
      detectActiveGamepad() {
        var _a, _b, _c, _d, _e, _f;
        if (this._physicalGamepadId < 0) {
          for (const gamepadBrowser in navigator.getGamepads()) {
            const gamepadIndex = (_a = navigator.getGamepads()[gamepadBrowser]) === null || _a === void 0 ? void 0 : _a.index;
            if (gamepadIndex === void 0) {
              continue;
            }
            let gamepadFoundInHandler = false;
            for (const gamepad in (_b = this._player) === null || _b === void 0 ? void 0 : _b._channels.control.getGamepadHandlers()) {
              if (((_c = this._player) === null || _c === void 0 ? void 0 : _c._channels.control.getGamepadHandlers()[gamepad]) instanceof _Gamepad && ((_d = this._player) === null || _d === void 0 ? void 0 : _d._channels.control.getGamepadHandlers()[gamepad])._physicalGamepadId === ((_e = navigator.getGamepads()[gamepadBrowser]) === null || _e === void 0 ? void 0 : _e.index)) {
                console.log("[Gamepad] Active gamepad already detected:", gamepadIndex, ((_f = this._player) === null || _f === void 0 ? void 0 : _f._channels.control.getGamepadHandlers()[gamepad])._physicalGamepadId);
                gamepadFoundInHandler = true;
                continue;
              }
            }
            if (gamepadFoundInHandler === false) {
              this._physicalGamepadId = gamepadIndex;
              console.log("[Gamepad] Active gamepad detected:", this._physicalGamepadId);
            }
          }
        } else {
          console.log("[Gamepad] Physical gamepad already detected:", this._physicalGamepadId);
        }
      }
      onGamepadConnected(event) {
        var _a, _b, _c;
        if (this._physicalGamepadId < 0) {
          for (const gamepad in (_a = this._player) === null || _a === void 0 ? void 0 : _a._channels.control.getGamepadHandlers()) {
            if (((_b = this._player) === null || _b === void 0 ? void 0 : _b._channels.control.getGamepadHandlers()[gamepad]) instanceof _Gamepad && ((_c = this._player) === null || _c === void 0 ? void 0 : _c._channels.control.getGamepadHandlers()[gamepad])._physicalGamepadId === event.gamepad.index) {
              return;
            }
          }
          this._physicalGamepadId = event.gamepad.index;
        }
      }
      onGamepadDisconnected(event) {
        if (event.gamepad.index === this._physicalGamepadId) {
          this._physicalGamepadId = -1;
        }
      }
      hasOverrideButtons() {
        return Object.keys(this._gamepadOverride.buttons).length > 0;
      }
      getGamepadState() {
        const gamepad = this.getGamepad(this._physicalGamepadId);
        if ((this._physicalGamepadId < 0 || gamepad === void 0 || this._isFocused === false) && this.hasOverrideButtons() === false) {
          return void 0;
        }
        const frame = this.getDefaultFamepadFrame();
        frame.GamepadIndex = this._index;
        if (gamepad !== void 0) {
          for (const button in this._options.gamepad_mapping) {
            frame[button] = gamepad.buttons[this._options.gamepad_mapping[button]].value;
          }
          for (const axis in this._options.gamepad_axes_mapping) {
            frame[axis] = this.normaliseAxis(gamepad.axes[this._options.gamepad_axes_mapping[axis]]);
          }
        }
        for (const button in this._gamepadOverride.buttons) {
          frame[button] = this._gamepadOverride.buttons[button];
          if (this._gamepadOverride.buttons[button] === 0) {
            const newOverrideButtons = {};
            for (const oButton in this._gamepadOverride.buttons) {
              if (this._gamepadOverride.buttons[oButton] !== 0) {
                newOverrideButtons[oButton] = this._gamepadOverride.buttons[oButton];
              }
            }
            this._gamepadOverride.buttons = newOverrideButtons;
          }
        }
        if (frame.View > 0 && frame.Menu > 0) {
          frame.View = 0;
          frame.Menu = 0;
          frame.Nexus = 1;
        }
        return frame;
      }
      getGamepad(index = -1) {
        const gamepad = navigator.getGamepads()[index];
        if (gamepad !== null) {
          return gamepad;
        } else {
          return void 0;
        }
      }
      getPhysicalGamepadId() {
        return this._physicalGamepadId;
      }
      handleVibration(report) {
        var _a, _b;
        if (this._physicalGamepadId < 0) {
          console.log("[Gamepad] Received a vibration report but no physical gamepad is connected");
          return;
        }
        const gamepad = this.getGamepad(this._physicalGamepadId);
        if (gamepad === void 0) {
          console.log("[Gamepad] Received a vibration report but no physical gamepad is connected");
          return;
        }
        if (this._options.enable_vibration === false) {
          return;
        }
        const rumbleData = {
          startDelay: 0,
          duration: report.durationMs,
          weakMagnitude: report.rightMotorPercent,
          strongMagnitude: report.leftMotorPercent,
          leftTrigger: report.leftTriggerMotorPercent,
          rightTrigger: report.rightTriggerMotorPercent
        };
        if (((_a = gamepad.vibrationActuator) === null || _a === void 0 ? void 0 : _a.type) === "dual-rumble") {
          const intensityRumble = report.rightMotorPercent < 0.6 ? (0.6 - report.rightMotorPercent) / 2 : 0;
          const intensityRumbleTriggers = (report.leftTriggerMotorPercent + report.rightTriggerMotorPercent) / 4;
          const endIntensity = Math.min(intensityRumble, intensityRumbleTriggers);
          rumbleData.weakMagnitude = Math.min(1, report.rightMotorPercent + endIntensity);
          rumbleData.leftTrigger = 0;
          rumbleData.rightTrigger = 0;
          (_b = gamepad.vibrationActuator) === null || _b === void 0 ? void 0 : _b.playEffect("dual-rumble", rumbleData);
          clearInterval(this._rumbleInterval);
          if (report.repeat > 0) {
            let repeatCount = report.repeat;
            this._rumbleInterval = setInterval(() => {
              var _a2;
              if (repeatCount <= 0) {
                clearInterval(this._rumbleInterval);
              }
              if (gamepad.vibrationActuator !== void 0) {
                (_a2 = gamepad.vibrationActuator) === null || _a2 === void 0 ? void 0 : _a2.playEffect("dual-rumble", rumbleData);
              }
              repeatCount--;
            }, report.delayMs + report.durationMs);
          }
        } else {
          console.log("[Gamepad] Unknown vibration type:", gamepad.vibrationActuator.type);
        }
      }
      normaliseAxis(value) {
        if (Math.abs(value) < this._options.gamepad_deadzone) {
          return 0;
        }
        value = value - Math.sign(value) * this._options.gamepad_deadzone;
        value /= 1 - this._options.gamepad_deadzone;
        return value;
      }
    };
    exports.default = Gamepad2;
  }
});

// dist/channel/control.js
var require_control = __commonJS({
  "dist/channel/control.js"(exports) {
    "use strict";
    var __importDefault = exports && exports.__importDefault || function(mod) {
      return mod && mod.__esModule ? mod : { "default": mod };
    };
    Object.defineProperty(exports, "__esModule", { value: true });
    var gamepad_1 = __importDefault(require_gamepad());
    var channel_1 = __importDefault(require_channel());
    var ControlChannel = class extends channel_1.default {
      constructor() {
        super(...arguments);
        this._gamepadHandlers = {
          0: void 0,
          1: void 0,
          2: void 0,
          3: void 0
        };
      }
      getChannelName() {
        return "control";
      }
      getChannelConfig() {
        return {
          protocol: "controlV1",
          ordered: true
        };
      }
      destroy() {
        var _a, _b, _c, _d;
        clearInterval(this._keyframeInterval);
        (_a = this._gamepadHandlers[0]) === null || _a === void 0 ? void 0 : _a.detach();
        (_b = this._gamepadHandlers[1]) === null || _b === void 0 ? void 0 : _b.detach();
        (_c = this._gamepadHandlers[2]) === null || _c === void 0 ? void 0 : _c.detach();
        (_d = this._gamepadHandlers[3]) === null || _d === void 0 ? void 0 : _d.detach();
      }
      sendAuthorization() {
        const authRequest = JSON.stringify({
          "message": "authorizationRequest",
          "accessKey": "4BDB3609-C1F1-4195-9B37-FEFF45DA8B8E"
        });
        this.send(authRequest);
        this.sendGamepadState(0, true);
        this.sendGamepadState(0, false);
        if (this.getPlayer()._config.keyframe_interval > 0) {
          this._keyframeInterval = setInterval(() => {
            this.requestKeyframeRequest(true);
          }, this.getPlayer()._config.keyframe_interval * 1e3);
        }
      }
      sendGamepadState(gamepadIndex, wasAdded = true, handler = void 0) {
        var _a;
        if (wasAdded === true) {
          if (handler !== void 0) {
            if (this._gamepadHandlers[gamepadIndex] !== void 0) {
              (_a = this._gamepadHandlers[gamepadIndex]) === null || _a === void 0 ? void 0 : _a.detach();
            }
            this._gamepadHandlers[gamepadIndex] = handler;
          }
        } else {
          this._gamepadHandlers[gamepadIndex] = void 0;
        }
        const gamepadRequest = JSON.stringify({
          "message": "gamepadChanged",
          "gamepadIndex": gamepadIndex,
          "wasAdded": wasAdded
        });
        this.send(gamepadRequest);
      }
      requestKeyframeRequest(ifrRequested = false) {
        const keyframeRequest = JSON.stringify({
          message: "videoKeyframeRequested",
          ifrRequested
        });
        this.send(keyframeRequest);
      }
      getGamepadHandlers() {
        return this._gamepadHandlers;
      }
      getGamepadHandler(index) {
        for (const gamepad in this.getPlayer()._channels.control.getGamepadHandlers()) {
          if (this.getPlayer()._channels.control.getGamepadHandlers()[gamepad] instanceof gamepad_1.default && this.getPlayer()._channels.control.getGamepadHandlers()[gamepad].getPhysicalGamepadId() === index) {
            return this.getPlayer()._channels.control.getGamepadHandlers()[gamepad];
          }
        }
        return void 0;
      }
    };
    exports.default = ControlChannel;
  }
});

// dist/channel/input/packet.js
var require_packet = __commonJS({
  "dist/channel/input/packet.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.ReportTypes = void 0;
    var ReportTypes;
    (function(ReportTypes2) {
      ReportTypes2[ReportTypes2["None"] = 0] = "None";
      ReportTypes2[ReportTypes2["Metadata"] = 1] = "Metadata";
      ReportTypes2[ReportTypes2["Gamepad"] = 2] = "Gamepad";
      ReportTypes2[ReportTypes2["Pointer"] = 4] = "Pointer";
      ReportTypes2[ReportTypes2["ClientMetadata"] = 8] = "ClientMetadata";
      ReportTypes2[ReportTypes2["ServerMetadata"] = 16] = "ServerMetadata";
      ReportTypes2[ReportTypes2["Mouse"] = 32] = "Mouse";
      ReportTypes2[ReportTypes2["Keyboard"] = 64] = "Keyboard";
      ReportTypes2[ReportTypes2["Vibration"] = 128] = "Vibration";
      ReportTypes2[ReportTypes2["Sensor"] = 256] = "Sensor";
      ReportTypes2[ReportTypes2["UnreliableInputReport"] = 512] = "UnreliableInputReport";
      ReportTypes2[ReportTypes2["UnreliableInputAck"] = 1024] = "UnreliableInputAck";
    })(ReportTypes || (exports.ReportTypes = ReportTypes = {}));
    var InputPacket = class {
      constructor(sequence) {
        this._reportType = ReportTypes.None;
        this._totalSize = -1;
        this._sequence = -1;
        this._metadataFrames = [];
        this._gamepadFrames = [];
        this._pointerFrames = [];
        this._mouseFrames = [];
        this._keyboardFrames = [];
        this._maxTouchpoints = 0;
        this._serverVideoWidth = 0;
        this._serverVideoHeight = 0;
        this._sequence = sequence;
      }
      setStreamConfig(options) {
        this._serverVideoWidth = options.width;
        this._serverVideoHeight = options.height;
      }
      setMetadata(maxTouchpoints = 1) {
        this._reportType = ReportTypes.ClientMetadata;
        this._totalSize = 15;
        this._maxTouchpoints = maxTouchpoints;
      }
      setData(metadataQueue, gamepadQueue, pointerQueue, mouseQueue, keyboardQueue) {
        let size = 14;
        if (metadataQueue.length > 0) {
          this._reportType |= ReportTypes.Metadata;
          size = size + this._calculateMetadataSize(metadataQueue);
          this._metadataFrames = metadataQueue;
        }
        if (gamepadQueue.length > 0) {
          this._reportType |= ReportTypes.Gamepad;
          size = size + this._calculateGamepadSize(gamepadQueue);
          this._gamepadFrames = gamepadQueue;
        }
        if (pointerQueue.length > 0) {
          this._reportType |= ReportTypes.Pointer;
          size = size + this._calculatePointerSize(pointerQueue);
          this._pointerFrames = pointerQueue;
        }
        if (mouseQueue.length > 0) {
          this._reportType |= ReportTypes.Mouse;
          size = size + this._calculateMouseSize(mouseQueue);
          this._mouseFrames = mouseQueue;
        }
        if (keyboardQueue.length > 0) {
          this._reportType |= ReportTypes.Keyboard;
          size = size + this._calculateKeyboardSize(keyboardQueue);
          this._keyboardFrames = keyboardQueue;
        }
        this._totalSize = size;
      }
      _calculateMetadataSize(frames) {
        return 1 + 7 * 4 * frames.length;
      }
      _calculateGamepadSize(frames) {
        return 1 + 23 * frames.length;
      }
      _calculatePointerSize(frames) {
        let pointerSize = 1;
        for (const frame in frames) {
          pointerSize = pointerSize + 1 + frames[frame].events.length * 20;
        }
        return pointerSize;
      }
      _calculateMouseSize(frames) {
        return 1 + 18 * frames.length;
      }
      _calculateKeyboardSize(frames) {
        return 1 + 3 * frames.length;
      }
      _writeMetadataData(packet, offset, frames) {
        packet.setUint8(offset, frames.length);
        offset++;
        if (frames.length >= 30) {
          console.warn("metadataQueue is bigger then 30. This might impact reliability!");
        }
        for (; frames.length > 0; ) {
          const frame = frames.shift();
          if (frame === void 0) {
            break;
          }
          const firstFramePacketArrivalTimeMs = frame.firstFramePacketArrivalTimeMs;
          const frameSubmittedTimeMs = frame.frameSubmittedTimeMs;
          const frameDecodedTimeMs = frame.frameDecodedTimeMs;
          const frameRenderedTimeMs = frame.frameRenderedTimeMs;
          const framePacketTime = performance.now();
          const frameDateNow = performance.now();
          packet.setUint32(offset, frame.serverDataKey, true);
          packet.setUint32(offset + 4, firstFramePacketArrivalTimeMs, true);
          packet.setUint32(offset + 8, frameSubmittedTimeMs, true);
          packet.setUint32(offset + 12, frameDecodedTimeMs, true);
          packet.setUint32(offset + 16, frameRenderedTimeMs, true);
          packet.setUint32(offset + 20, framePacketTime, true);
          packet.setUint32(offset + 24, frameDateNow, true);
          offset += 28;
        }
        return offset;
      }
      _writeGamepadData(packet, offset, frames) {
        packet.setUint8(offset, frames.length);
        offset++;
        if (frames.length >= 30) {
          console.warn("gamepadQueue is bigger then 30. This might impact reliability!");
        }
        for (; frames.length > 0; ) {
          const shift = frames.shift();
          if (shift !== void 0) {
            const input = shift;
            packet.setUint8(offset, input.GamepadIndex);
            offset++;
            let buttonMask = 0;
            if (input.Nexus > 0) {
              buttonMask |= 2;
            }
            if (input.Menu > 0) {
              buttonMask |= 4;
            }
            if (input.View > 0) {
              buttonMask |= 8;
            }
            if (input.A > 0) {
              buttonMask |= 16;
            }
            if (input.B > 0) {
              buttonMask |= 32;
            }
            if (input.X > 0) {
              buttonMask |= 64;
            }
            if (input.Y > 0) {
              buttonMask |= 128;
            }
            if (input.DPadUp > 0) {
              buttonMask |= 256;
            }
            if (input.DPadDown > 0) {
              buttonMask |= 512;
            }
            if (input.DPadLeft > 0) {
              buttonMask |= 1024;
            }
            if (input.DPadRight > 0) {
              buttonMask |= 2048;
            }
            if (input.LeftShoulder > 0) {
              buttonMask |= 4096;
            }
            if (input.RightShoulder > 0) {
              buttonMask |= 8192;
            }
            if (input.LeftThumb > 0) {
              buttonMask |= 16384;
            }
            if (input.RightThumb > 0) {
              buttonMask |= 32768;
            }
            packet.setUint16(offset, buttonMask, true);
            packet.setInt16(offset + 2, this._normalizeAxisValue(input.LeftThumbXAxis), true);
            packet.setInt16(offset + 4, this._normalizeAxisValue(-input.LeftThumbYAxis), true);
            packet.setInt16(offset + 6, this._normalizeAxisValue(input.RightThumbXAxis), true);
            packet.setInt16(offset + 8, this._normalizeAxisValue(-input.RightThumbYAxis), true);
            packet.setUint16(offset + 10, this._normalizeTriggerValue(input.LeftTrigger), true);
            packet.setUint16(offset + 12, this._normalizeTriggerValue(input.RightTrigger), true);
            packet.setUint32(offset + 14, 1, true);
            packet.setUint32(offset + 18, 1, false);
            offset += 22;
          }
        }
        return offset;
      }
      _writePointerData(packet, offset, frames) {
        packet.setUint8(offset, 1);
        offset++;
        if (frames.length >= 2) {
          console.warn("pointerQueue is bigger then 1. Only one event will be sent.");
        }
        const shift = frames.shift();
        if (shift !== void 0) {
          packet.setUint8(offset, shift.events.length);
          offset++;
          const screenWidth = this._serverVideoWidth;
          const screenHeight = this._serverVideoHeight;
          for (const event in shift.events) {
            const rect = shift.events[event].target.getBoundingClientRect();
            let e = 0.06575749909301447 * (screenHeight / 1);
            let n = 0.06575749909301447 * (screenWidth / 1);
            e = 1;
            n = 1;
            if (shift.events[event].type === "pointerup") {
              e = 0;
              n = 0;
            }
            packet.setUint16(offset, e, true);
            packet.setUint16(offset + 2, n, true);
            packet.setUint8(offset + 4, 255 * shift.events[event].pressure);
            packet.setUint16(offset + 5, shift.events[event].twist, true);
            packet.setUint32(offset + 7, 0, true);
            let o = (shift.events[event].x - rect.left) * (screenWidth / rect.width), l = (shift.events[event].y - rect.top) * (screenHeight / rect.height);
            if (shift.events[event].type === "pointerup") {
              o = 0;
              l = 0;
            }
            packet.setUint32(offset + 11, o, true);
            packet.setUint32(offset + 15, l, true);
            packet.setUint8(offset + 19, shift.events[event].type === "pointerdown" ? 1 : shift.events[event].type === "pointerup" ? 2 : shift.events[event].type === "pointermove" ? 3 : 0);
            offset = offset + 20;
          }
        }
        return offset;
      }
      _writeMouseData(packet, offset, frames) {
        packet.setUint8(offset, frames.length);
        offset++;
        if (frames.length >= 30) {
          console.warn("mouseQueue is bigger then 30. This might impact reliability!");
        }
        for (; frames.length > 0; ) {
          const shift = frames.shift();
          if (shift !== void 0) {
            const input = shift;
            packet.setUint32(offset, input.X, true);
            packet.setUint32(offset + 4, input.Y, true);
            packet.setUint32(offset + 8, input.WheelX, true);
            packet.setUint32(offset + 12, input.WheelY, true);
            packet.setUint8(offset + 16, input.Buttons);
            packet.setUint8(offset + 17, input.Relative);
            offset += 18;
          }
        }
        return offset;
      }
      _writeKeyboardData(packet, offset, frames) {
        packet.setUint8(offset, frames.length);
        offset++;
        if (frames.length >= 30) {
          console.warn("keyboardQueue is bigger then 30. This might impact reliability!");
        }
        for (; frames.length > 0; ) {
          const shift = frames.shift();
          if (shift !== void 0) {
            const input = shift;
            packet.setUint8(offset, 2);
            packet.setUint8(offset + 1, input.pressed ? 1 : 0);
            packet.setUint8(offset + 2, input.keyCode);
            offset += 3;
          }
        }
        return offset;
      }
      toBuffer() {
        const metadataAlloc = new Uint8Array(this._totalSize);
        const packet = new DataView(metadataAlloc.buffer);
        packet.setUint16(0, this._reportType, true);
        packet.setUint32(2, this._sequence, true);
        packet.setFloat64(6, performance.now(), true);
        let offset = 14;
        if (this._metadataFrames.length > 0) {
          offset = this._writeMetadataData(packet, offset, this._metadataFrames);
        }
        if (this._gamepadFrames.length > 0) {
          offset = this._writeGamepadData(packet, offset, this._gamepadFrames);
        }
        if (this._pointerFrames.length > 0) {
          offset = this._writePointerData(packet, offset, this._pointerFrames);
        }
        if (this._mouseFrames.length > 0) {
          offset = this._writeMouseData(packet, offset, this._mouseFrames);
        }
        if (this._keyboardFrames.length > 0) {
          offset = this._writeKeyboardData(packet, offset, this._keyboardFrames);
        }
        if (this._reportType === ReportTypes.ClientMetadata) {
          packet.setUint8(offset, this._maxTouchpoints);
          offset++;
        }
        if (offset !== offset) {
          throw new Error("Packet length mismatch. Something is wrong!");
        }
        return packet;
      }
      _normalizeTriggerValue(e) {
        if (e < 0) {
          return this._convertToUInt16(0);
        }
        const t = 65535 * e, a = t > 65535 ? 65535 : t;
        return this._convertToUInt16(a);
      }
      _normalizeAxisValue(e) {
        const t = this._convertToInt16(32767), a = this._convertToInt16(-32767), n = e * t;
        return n > t ? t : n < a ? a : this._convertToInt16(n);
      }
      _convertToInt16(e) {
        const int = new Int16Array(1);
        return int[0] = e, int[0];
      }
      _convertToUInt16(e) {
        const int = new Uint16Array(1);
        return int[0] = e, int[0];
      }
    };
    exports.default = InputPacket;
  }
});

// dist/channel/input/queue.js
var require_queue = __commonJS({
  "dist/channel/input/queue.js"(exports) {
    "use strict";
    var __importDefault = exports && exports.__importDefault || function(mod) {
      return mod && mod.__esModule ? mod : { "default": mod };
    };
    Object.defineProperty(exports, "__esModule", { value: true });
    var packet_1 = __importDefault(require_packet());
    var InputQueue = class {
      constructor(player) {
        this._inputSequenceNum = 0;
        this._metadataQueue = [];
        this._gamepadQueue = [];
        this._pointerQueue = [];
        this._mouseQueue = [];
        this._keyboardQueue = [];
        this._player = player;
      }
      queueMetadataFrame(data) {
        this._metadataQueue.push(data);
        this.checkQueueAndSend();
      }
      queueGamepadFrame(data) {
        this._gamepadQueue.push(data);
        this.checkQueueAndSend();
      }
      queueGamepadFrames(frames, forceSend = false) {
        for (const frame in frames) {
          this._gamepadQueue.push(frames[frame]);
        }
        this.checkQueueAndSend(forceSend);
      }
      queueMouseFrame(data) {
        this._mouseQueue.push(data);
        this.checkQueueAndSend();
      }
      queueKeyboardFrame(data) {
        this._keyboardQueue.push(data);
        this.checkQueueAndSend();
      }
      queuePointerFrame(data) {
        if (this._pointerQueue.length > 0) {
          this._pointerQueue[0].events = this._pointerQueue[0].events.concat(data.events);
        } else {
          this._pointerQueue.push(data);
        }
        this.checkQueueAndSend();
      }
      checkQueueAndSend(forceSend = false) {
        if (forceSend === true) {
          this.sendQueue();
          return;
        }
        if (this._metadataQueue.length > 5) {
          this.sendQueue();
        } else if (this._metadataQueue.length > 0) {
          if (this._gamepadQueue.length > 0) {
            this.sendQueue();
          } else if (this._mouseQueue.length > 0) {
            this.sendQueue();
          } else if (this._keyboardQueue.length > 0) {
            this.sendQueue();
          } else if (this._pointerQueue.length > 0) {
            this.sendQueue();
          }
        }
      }
      sendQueue() {
        const packet = new packet_1.default(this.getSequenceNum());
        if (this._pointerQueue.length > 0) {
          packet.setStreamConfig({
            width: this._player._channels.input.getServerVideoWidth(),
            height: this._player._channels.input.getServerVideoHeight()
          });
        }
        packet.setData(this._metadataQueue, this._gamepadQueue, this._pointerQueue, this._mouseQueue, this._keyboardQueue);
        this._player._channels.input.send(packet.toBuffer());
        this.clearQueues();
      }
      clearQueues() {
        this._metadataQueue = [];
        this._gamepadQueue = [];
        this._pointerQueue = [];
        this._mouseQueue = [];
        this._keyboardQueue = [];
      }
      getSequenceNum() {
        this._inputSequenceNum++;
        return this._inputSequenceNum;
      }
    };
    exports.default = InputQueue;
  }
});

// dist/channel/input.js
var require_input = __commonJS({
  "dist/channel/input.js"(exports) {
    "use strict";
    var __createBinding = exports && exports.__createBinding || (Object.create ? (function(o, m, k, k2) {
      if (k2 === void 0) k2 = k;
      var desc = Object.getOwnPropertyDescriptor(m, k);
      if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
        desc = { enumerable: true, get: function() {
          return m[k];
        } };
      }
      Object.defineProperty(o, k2, desc);
    }) : (function(o, m, k, k2) {
      if (k2 === void 0) k2 = k;
      o[k2] = m[k];
    }));
    var __setModuleDefault = exports && exports.__setModuleDefault || (Object.create ? (function(o, v) {
      Object.defineProperty(o, "default", { enumerable: true, value: v });
    }) : function(o, v) {
      o["default"] = v;
    });
    var __importStar = exports && exports.__importStar || /* @__PURE__ */ (function() {
      var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function(o2) {
          var ar = [];
          for (var k in o2) if (Object.prototype.hasOwnProperty.call(o2, k)) ar[ar.length] = k;
          return ar;
        };
        return ownKeys(o);
      };
      return function(mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) {
          for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        }
        __setModuleDefault(result, mod);
        return result;
      };
    })();
    var __importDefault = exports && exports.__importDefault || function(mod) {
      return mod && mod.__esModule ? mod : { "default": mod };
    };
    Object.defineProperty(exports, "__esModule", { value: true });
    var channel_1 = __importDefault(require_channel());
    var packet_1 = __importStar(require_packet());
    var queue_1 = __importDefault(require_queue());
    var gamepad_1 = __importDefault(require_gamepad());
    var InputChannel = class extends channel_1.default {
      constructor() {
        super(...arguments);
        this._serverVideoWidth = 0;
        this._serverVideoHeight = 0;
        this._inputQueue = new queue_1.default(this.getPlayer());
      }
      getChannelName() {
        return "input";
      }
      getChannelConfig() {
        return {
          ordered: true,
          protocol: "1.0"
        };
      }
      getServerVideoWidth() {
        return this._serverVideoWidth;
      }
      getServerVideoHeight() {
        return this._serverVideoHeight;
      }
      start() {
        const Packet = new packet_1.default(0);
        Packet.setMetadata(navigator.maxTouchPoints > 1 ? navigator.maxTouchPoints : 1);
        this.send(Packet.toBuffer());
        console.log("[InputChannel] Sent metadata:", Packet, Packet.toBuffer());
        setTimeout(this.gamepadStateLoop.bind(this), 16);
      }
      onMessage(event) {
        const dataView = new DataView(event.data);
        const reportType = dataView.getUint8(0);
        console.log("[InputChannel] received:", dataView);
        if (reportType === packet_1.ReportTypes.Vibration) {
          console.log("Received a vibration report");
          dataView.getUint8(2);
          const gamepadIndex = dataView.getUint8(3);
          const gamepad = this.getPlayer()._channels.control.getGamepadHandler(gamepadIndex);
          if (gamepad !== void 0) {
            const leftMotorPercent = dataView.getUint8(4) / 100;
            const rightMotorPercent = dataView.getUint8(5) / 100;
            const leftTriggerMotorPercent = dataView.getUint8(6) / 100;
            const rightTriggerMotorPercent = dataView.getUint8(7) / 100;
            const durationMs = dataView.getUint16(8, true);
            const delayMs = dataView.getUint16(10, true);
            const repeat = dataView.getUint8(12);
            const rumble = {
              gamepadIndex,
              leftMotorPercent,
              rightMotorPercent,
              leftTriggerMotorPercent,
              rightTriggerMotorPercent,
              durationMs,
              delayMs,
              repeat
            };
            gamepad.handleVibration(rumble);
          } else {
            console.log("[InputChannel] Received a vibration report but no gamepad handler is available");
          }
        } else if (reportType === packet_1.ReportTypes.ServerMetadata) {
          console.log("[InputChannel] Received server video dimensions:", dataView.getUint32(2, true), dataView.getUint32(6, true));
          this._serverVideoHeight = dataView.getUint32(2, true);
          this._serverVideoWidth = dataView.getUint32(6, true);
        }
      }
      gamepadStateLoop() {
        const gamepadHandlers = this.getPlayer()._channels.control.getGamepadHandlers();
        const gamepadFrames = [];
        for (const gamepad in gamepadHandlers) {
          if (gamepadHandlers[gamepad] instanceof gamepad_1.default) {
            const frame = gamepadHandlers[gamepad].getGamepadState();
            if (frame !== void 0) {
              gamepadFrames.push(frame);
            }
          }
        }
        if (gamepadFrames.length > 0) {
          this.queueGamepadFrames(gamepadFrames);
        }
        setTimeout(this.gamepadStateLoop.bind(this), 16);
      }
      queueMetadataFrame(data) {
        return this._inputQueue.queueMetadataFrame(data);
      }
      queueGamepadFrames(frames, forceSend = false) {
        this._inputQueue.queueGamepadFrames(frames, forceSend);
      }
      queueMouseFrame(data) {
        this._inputQueue.queueMouseFrame(data);
      }
      queueKeyboardFrame(data) {
        this._inputQueue.queueKeyboardFrame(data);
      }
      queuePointerFrame(data) {
        this._inputQueue.queuePointerFrame(data);
      }
      destroy() {
      }
    };
    exports.default = InputChannel;
  }
});

// shim/uuid.js
var uuid_exports = {};
__export(uuid_exports, {
  v4: () => v4
});
var v4;
var init_uuid = __esm({
  "shim/uuid.js"() {
    "use strict";
    v4 = () => (crypto.randomUUID ? crypto.randomUUID() : '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, (c) => (Number(c) ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (Number(c) / 4)))).toString(16)));
  }
});

// dist/channel/message/handler.js
var require_handler = __commonJS({
  "dist/channel/message/handler.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var MessageHandler = class {
      constructor(channel, data) {
        this._channel = channel;
        this._data = data;
        this.handle(this._data);
      }
      handle(data) {
        console.log("[MessageHandler] Handling:", data);
        switch (data.target) {
          case "/streaming/sessionLifetimeManagement/serverInitiatedDisconnect":
            this.completeTransaction(data.id, "");
            this._channel.getPlayer().destroy();
            break;
          case "/streaming/properties/titleinfo":
            console.log("Title update:", data);
            break;
          case "/streaming/touchcontrols/showlayoutv2":
            break;
          case "/streaming/systemUi/messages/ShowMessageDialog":
            this.handleMessage(data);
            break;
          default:
            console.log("[MessageChannel] Unhandled transaction:", data);
        }
      }
      completeTransaction(id, data) {
        const transaction = JSON.stringify({
          "type": "TransactionComplete",
          "content": JSON.stringify(data),
          // 'content':'{\'Result\':0}',
          "id": id,
          "cv": ""
        });
        this._channel.send(transaction);
      }
      cancelTransaction(id, data) {
        const transaction = JSON.stringify({
          "type": "ReceiverCancel",
          "content": JSON.stringify(data),
          "id": id,
          "cv": ""
        });
        this._channel.send(transaction);
      }
      handleMessage(data) {
        const jsonData = JSON.parse(data.content);
        console.log(jsonData);
        if (confirm(jsonData.TitleText + "\n\n" + jsonData.ContentText)) {
          this.completeTransaction(data.id, { Result: 0 });
        } else {
          this.completeTransaction(data.id, { Result: 1 });
        }
      }
    };
    exports.default = MessageHandler;
  }
});

// dist/channel/message.js
var require_message = __commonJS({
  "dist/channel/message.js"(exports) {
    "use strict";
    var __importDefault = exports && exports.__importDefault || function(mod) {
      return mod && mod.__esModule ? mod : { "default": mod };
    };
    Object.defineProperty(exports, "__esModule", { value: true });
    var uuid_1 = (init_uuid(), __toCommonJS(uuid_exports));
    var channel_1 = __importDefault(require_channel());
    var handler_1 = __importDefault(require_handler());
    var MessageChannel = class extends channel_1.default {
      constructor() {
        super(...arguments);
        this._handshakeCompleted = false;
      }
      getChannelName() {
        return "message";
      }
      getChannelConfig() {
        return {
          protocol: "messageV1",
          ordered: true
        };
      }
      onOpen() {
        console.log("[MessageChannel] Sending handshake...");
        const handshake = JSON.stringify({
          "type": "Handshake",
          "version": "messageV1",
          "id": "be0bfc6d-1e83-4c8a-90ed-fa8601c5a179",
          "cv": "0"
        });
        this.send(handshake);
      }
      onMessage(event) {
        const data = JSON.parse(event.data);
        switch (data.type) {
          case "HandshakeAck":
            console.log("[MessageChannel] Handshake completed");
            this._handshakeCompleted = true;
            this.getPlayer()._channels.control.sendAuthorization();
            this.getPlayer()._channels.input.start();
            this.sendConfig();
            break;
          case "TransactionStart":
          case "Message":
            new handler_1.default(this, data);
            break;
          default:
            console.log("[MessageChannel] Unhandled message type:", data.type, data);
        }
      }
      sendConfig() {
        const systemUis = [];
        const systemVersion = [0, 2, 0];
        const uiConfig = JSON.stringify(this.generateMessage("/streaming/systemUi/configuration", {
          "version": systemVersion,
          "systemUis": systemUis
          // Xbox Windows app has [33], xCloud has [10,19,31,27,32,-41]
          // 8 = unknown
          // 10 = ShowVirtualKeyboard
          // 13 = unknown
          // 15 = unknown
          // 19 = ShowMessageDialog
          // 31 = ShowApplication
          // 27 = ShowPurchase
          // 32 = ShowTimerExtensions
          // 33 = Xbox windows app, disables the nexus menu on xCloud (Alt nexus menu?)
          // -44 = unknown
          // 40 = unknown
          // 41 = unknown
          // -43 = unknown
          // Possible options: Keyboard, PurchaseModal
        }));
        this.send(uiConfig);
        const clientConfig = JSON.stringify(this.generateMessage("/streaming/properties/clientappinstallidchanged", { "clientAppInstallId": "c97d7ee0-73b2-4239-bf1d-9d805a338429" }));
        this.send(clientConfig);
        const orientationConfig = JSON.stringify(this.generateMessage("/streaming/characteristics/orientationchanged", { "orientation": 0 }));
        this.send(orientationConfig);
        const touchConfig = JSON.stringify(this.generateMessage("/streaming/characteristics/touchinputenabledchanged", { "touchInputEnabled": false }));
        this.send(touchConfig);
        const deviceConfig = JSON.stringify(this.generateMessage("/streaming/characteristics/clientdevicecapabilities", {}));
        this.send(deviceConfig);
        const dimensionsConfig = JSON.stringify(this.generateMessage("/streaming/characteristics/dimensionschanged", {
          "horizontal": 1920,
          "vertical": 1080,
          "preferredWidth": 1920,
          "preferredHeight": 1080,
          "safeAreaLeft": 0,
          "safeAreaTop": 0,
          "safeAreaRight": 1920,
          "safeAreaBottom": 1080,
          "supportsCustomResolution": true
        }));
        this.send(dimensionsConfig);
      }
      generateMessage(path, data) {
        return {
          "type": "Message",
          "content": JSON.stringify(data),
          "id": (0, uuid_1.v4)(),
          "target": path,
          "cv": ""
        };
      }
      destroy() {
      }
    };
    exports.default = MessageChannel;
  }
});

// dist/lib/teredo.js
var require_teredo = __commonJS({
  "dist/lib/teredo.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var Teredo = class {
      constructor(address) {
        this._address = address;
        const split_str = this._address.split(":");
        const ipv4_part = split_str[6] + split_str[7];
        const ipv4_port_part = split_str[5];
        const ip_1 = ~parseInt(ipv4_part.substring(0, 2), 16) & 255;
        const ip_2 = ~parseInt(ipv4_part.substring(2, 4), 16) & 255;
        const ip_3 = ~parseInt(ipv4_part.substring(4, 6), 16) & 255;
        const ip_4 = ~parseInt(ipv4_part.substring(6, 8), 16) & 255;
        const port_1 = ~parseInt(ipv4_port_part.substring(0, 4), 16) & 65535;
        this._ipv4Address = ip_1 + "." + ip_2 + "." + ip_3 + "." + ip_4;
        this._ipv4Port = port_1;
      }
      getIpv4Address() {
        return this._ipv4Address;
      }
      getIpv4Port() {
        return this._ipv4Port;
      }
    };
    exports.default = Teredo;
  }
});

// dist/lib/ice.js
var require_ice = __commonJS({
  "dist/lib/ice.js"(exports) {
    "use strict";
    var __importDefault = exports && exports.__importDefault || function(mod) {
      return mod && mod.__esModule ? mod : { "default": mod };
    };
    Object.defineProperty(exports, "__esModule", { value: true });
    var teredo_1 = __importDefault(require_teredo());
    var Ice = class {
      constructor(player) {
        this._iceCandidates = [];
        this._peerConnection = player._peerConnection;
        this._peerConnection.addEventListener("icecandidate", (event) => {
          if (event.candidate) {
            this._iceCandidates.push(event.candidate);
          }
        });
      }
      getCandidates() {
        return this._iceCandidates;
      }
      setRemoteCandidates(candidates) {
        if (candidates.length === 0) {
          console.warn("Error: No candidates received!");
        }
        for (const candidate in candidates) {
          if (candidates[candidate].candidate === "a=end-of-candidates") {
            continue;
          }
          const candidateAddress = candidates[candidate].candidate.split(" ");
          if (candidateAddress.length > 4 && candidateAddress[4].substr(0, 4) === "2001") {
            const teredo = new teredo_1.default(candidateAddress[4]);
            this._peerConnection.addIceCandidate({
              candidate: "a=candidate:10 1 UDP 1 " + teredo.getIpv4Address() + " 9002 typ host ",
              sdpMLineIndex: candidates[candidate].sdpMLineIndex,
              sdpMid: candidates[candidate].sdpMid
            });
            this._peerConnection.addIceCandidate({
              candidate: "a=candidate:11 1 UDP 1 " + teredo.getIpv4Address() + " " + teredo.getIpv4Port() + " typ host ",
              sdpMLineIndex: candidates[candidate].sdpMLineIndex,
              sdpMid: candidates[candidate].sdpMid
            });
          }
          this._peerConnection.addIceCandidate({
            candidate: candidates[candidate].candidate,
            sdpMid: candidates[candidate].sdpMid,
            sdpMLineIndex: candidates[candidate].sdpMLineIndex
          });
        }
      }
    };
    exports.default = Ice;
  }
});

// dist/lib/sdp.js
var require_sdp = __commonJS({
  "dist/lib/sdp.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var Sdp = class {
      constructor(player) {
        this._player = player;
        this._peerConnection = player._peerConnection;
      }
      getAvailableCodecs() {
        var _a;
        const capabilities = (_a = RTCRtpReceiver.getCapabilities("video")) === null || _a === void 0 ? void 0 : _a.codecs;
        if (capabilities === void 0) {
          return [];
        }
        const codecs = [];
        for (const codec in capabilities) {
          if (!codecs.includes(capabilities[codec].mimeType)) {
            codecs.push(capabilities[codec].mimeType);
          }
        }
        return codecs;
      }
      // getServerCodecs() {
      //     for(const sender in this._peerConnection.getSenders()){
      //         console.log('Sender:', this._peerConnection.getSenders()[sender])
      //     }
      // }
      setLocalSDP(sdp) {
        var _a;
        console.log("[SDP] setLocalSDP() Setting local SDP:", sdp);
        if (this._player._config.video_bitrate > 0) {
          console.log("[SDP] Set max video bitrate to:", this._player._config.video_bitrate, "kbps");
          sdp.sdp = this._setBitrate(sdp.sdp, "video", this._player._config.video_bitrate);
        }
        if (this._player._config.audio_bitrate > 0) {
          console.log("[SDP] Set max audio bitrate to:", this._player._config.audio_bitrate, "kbps");
          sdp.sdp = this._setBitrate(sdp.sdp, "audio", this._player._config.audio_bitrate);
        }
        if (this._player._config.audio_mono !== true) {
          console.log("[SDP] setLocalSDP() Set audio to stereo");
          sdp.sdp = (_a = sdp.sdp) === null || _a === void 0 ? void 0 : _a.replace("useinbandfec=1", "useinbandfec=1; stereo=1");
        }
        return sdp;
      }
      setRemoteSDP(sdp) {
        console.log("[SDP] setRemoteSDP() Setting remote SDP:", sdp);
        return sdp;
      }
      getDefaultCodecPreferences() {
        var _a, _b, _c, _d;
        const capabilities = (_a = RTCRtpReceiver.getCapabilities("video")) === null || _a === void 0 ? void 0 : _a.codecs;
        if (capabilities === void 0) {
          return [];
        }
        const t1 = [];
        const t2 = [];
        const t3 = [];
        const t4 = [];
        for (const codec in capabilities) {
          if (capabilities[codec].mimeType.includes("H264")) {
            if ((_b = capabilities[codec].sdpFmtpLine) === null || _b === void 0 ? void 0 : _b.includes("profile-level-id=4d")) {
              t1.push(capabilities[codec]);
            } else if ((_c = capabilities[codec].sdpFmtpLine) === null || _c === void 0 ? void 0 : _c.includes("profile-level-id=42e")) {
              t2.push(capabilities[codec]);
            } else if ((_d = capabilities[codec].sdpFmtpLine) === null || _d === void 0 ? void 0 : _d.includes("profile-level-id=420")) {
              t3.push(capabilities[codec]);
            }
          } else if (capabilities[codec].mimeType.includes("ulpfec")) {
            t4.push(capabilities[codec]);
          } else if (capabilities[codec].mimeType.includes("flexfec")) {
            t4.push(capabilities[codec]);
          } else if (capabilities[codec].mimeType.includes("VP9")) {
            t4.push(capabilities[codec]);
          } else if (capabilities[codec].mimeType.includes("VP8")) {
            t4.push(capabilities[codec]);
          }
        }
        const codecOrder = [...t1, ...t2, ...t3, ...t4];
        return codecOrder;
      }
      _setBitrate(sdp, media, bitrate) {
        const lines = sdp.split("\n");
        let line = -1;
        for (let i = 0; i < lines.length; i++) {
          if (lines[i].indexOf("m=" + media) === 0) {
            line = i;
            break;
          }
        }
        if (line === -1) {
          console.debug("Could not find the m line for", media);
          return sdp;
        }
        line++;
        while (lines[line].indexOf("i=") === 0 || lines[line].indexOf("c=") === 0) {
          line++;
        }
        if (lines[line].indexOf("b") === 0) {
          lines[line] = "b=AS:" + bitrate;
          return lines.join("\n");
        }
        let newLines = lines.slice(0, line);
        newLines.push("b=AS:" + bitrate);
        newLines = newLines.concat(lines.slice(line, lines.length));
        return newLines.join("\n");
      }
    };
    exports.default = Sdp;
  }
});

// dist/lib/stats.js
var require_stats = __commonJS({
  "dist/lib/stats.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var Stats = class {
      constructor(player) {
        this._videoCodec = "";
        this._audioCodec = "";
        this._videoWidth = 0;
        this._videoHeight = 0;
        this._videoFps = 0;
        this._rtt = 0;
        this._remoteHost = "";
        this._remotePort = 0;
        this._remoteIsLocal = false;
        this._remoteIsIpv6 = false;
        this._activeRemoteCandidate = "";
        this._player = player;
        this._peerConnection = player._peerConnection;
        setInterval(this.loop.bind(this), 1e3);
      }
      loop() {
        this._peerConnection.getStats().then((stats) => {
          stats.forEach((report) => {
            if (report.type === "inbound-rtp") {
              this.readInboundRtp(report);
            } else if (report.type === "candidate-pair" && report.packetsReceived !== void 0 && report.packetsReceived > 0) {
              this.readCandidatePair(report);
            } else if (report.type === "remote-candidate") {
              this.readRemoteCandidate(report);
            }
          });
        });
      }
      readInboundRtp(report) {
        if (report.kind === "video" && report.codecId && report.packetsReceived !== void 0 && report.packetsReceived > 0) {
          if (report.codecId.includes("profile-level-id=4d")) {
            this._videoCodec = "H264 (High)";
          } else if (report.codecId.includes("profile-level-id=42e")) {
            this._videoCodec = "H264 (Normal)";
          } else if (report.codecId.includes("profile-level-id=420")) {
            this._videoCodec = "H264 (Low)";
          } else {
            this._videoCodec = "Other (" + report.codecId + ")";
          }
          if (report.frameWidth) {
            this._videoWidth = report.frameWidth;
          }
          if (report.frameHeight) {
            this._videoHeight = report.frameHeight;
          }
          if (report.framesPerSecond) {
            this._videoFps = report.framesPerSecond;
          }
        } else if (report.kind === "audio" && report.codecId && report.packetsReceived !== void 0 && report.packetsReceived > 0) {
          this._audioCodec = report.codecId;
        }
      }
      readCandidatePair(report) {
        this._activeRemoteCandidate = report.remoteCandidateId;
        this._rtt = report.currentRoundTripTime;
      }
      readRemoteCandidate(report) {
        if (report.id !== this._activeRemoteCandidate) {
          return;
        }
        if (this.isPrivateIP(report.address)) {
          this._remoteIsLocal = true;
        } else {
          this._remoteIsLocal = false;
        }
        if (this.isIpv6(report.address)) {
          this._remoteIsIpv6 = true;
        } else {
          this._remoteIsIpv6 = false;
        }
        this._remoteHost = report.address;
        this._remotePort = report.port;
      }
      isPrivateIP(ip) {
        const parts = ip.split(".");
        return parts[0] === "10" || parts[0] === "172" && (parseInt(parts[1], 10) >= 16 && parseInt(parts[1], 10) <= 31) || parts[0] === "192" && parts[1] === "168";
      }
      isIpv6(ip) {
        const parts = ip.split(":");
        return parts.length > 3 ? true : false;
      }
    };
    exports.default = Stats;
  }
});

// dist/render/overlay.js
var require_overlay = __commonJS({
  "dist/render/overlay.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var Overlay = class {
      constructor(videoComponent, player) {
        this._overlays = {
          debug: void 0
        };
        this._videoComponent = videoComponent;
        this._player = player;
      }
      toggleDebug() {
        if (this._overlays.debug === void 0) {
          this.createDebugOverlay();
        } else {
          this.destroy();
        }
      }
      createDebugOverlay() {
        var _a, _b, _c;
        this._overlays.debug = document.createElement("div");
        this._overlays.debug.id = "playerDebugOverlay";
        this._overlays.debug.style.position = "absolute";
        this._overlays.debug.style.top = "0";
        this._overlays.debug.style.left = "0";
        this._overlays.debug.style.width = ((_a = this._videoComponent.getElement()) === null || _a === void 0 ? void 0 : _a.style.width) || "100%";
        this._overlays.debug.style.height = ((_b = this._videoComponent.getElement()) === null || _b === void 0 ? void 0 : _b.style.height) || "auto";
        this._overlays.debug.style.background = "linear-gradient(0deg, rgba(0,0,0, 0) 0%, rgba(0,0,0, 0) 75%, rgba(0,0,0, 0.5) 100%)";
        this._overlays.debug.style.padding = "10px";
        (_c = document.getElementById(this._player.getElementId())) === null || _c === void 0 ? void 0 : _c.appendChild(this._overlays.debug);
        setTimeout(() => {
          this.refreshDebugOverlay();
        }, 500);
        this.refreshDebugOverlay();
      }
      destroy() {
        var _a;
        (_a = this._overlays.debug) === null || _a === void 0 ? void 0 : _a.remove();
        this._overlays.debug = void 0;
      }
      refreshDebugOverlay() {
        if (this._overlays.debug !== void 0) {
          this._overlays.debug.innerHTML = "";
          this._overlays.debug.appendChild(this.createLabel("Local Play", this._player.getStats()._remoteIsLocal ? "Local" : "Remote", this._player.getStats()._remoteIsLocal ? "ok" : "warning"));
          this._overlays.debug.appendChild(this.createLabel("Resolution", this._player.getStats()._videoWidth + "x" + this._player.getStats()._videoHeight, "ok"));
          this._overlays.debug.appendChild(this.createLabel("FPS", this._player.getStats()._videoFps.toString(), this._player.getStats()._videoFps >= 58 ? "ok" : "warning"));
          this._overlays.debug.appendChild(this.createLabel("Connection", this._player.getStats()._remoteIsIpv6 ? "IPv6" : "IPv4", "ok"));
          this._overlays.debug.appendChild(this.createLabel("Video", this._player.getStats()._videoCodec, "ok"));
          const rttButtonState = this._player.getStats()._rtt * 1e3 > 75 ? "error" : this._player.getStats()._rtt * 1e3 > 40 ? "warning" : "ok";
          this._overlays.debug.appendChild(this.createLabel("RTT", (this._player.getStats()._rtt * 1e3).toString() + " ms", rttButtonState));
          setTimeout(() => {
            this.refreshDebugOverlay();
          }, 500);
        }
      }
      createLabel(text, value = "", style = "") {
        const labelStyle = {
          borderRadius: "5px",
          background: "linear-gradient(0deg, rgba(28,26,26,1) 0%, rgba(47,45,45,1) 100%)",
          padding: "10px",
          fontSize: "12px",
          marginTop: "3px",
          marginRight: "10px",
          marginBottom: "2px",
          textTransform: "uppercase",
          color: "white",
          display: "inline-block"
        };
        const element = document.createElement("span");
        const colors = {
          "error": "rgb(220, 53, 69)",
          "warning": "rgb(255, 193, 7)",
          "ok": "rgb(25, 135, 84)"
        };
        if (value !== "") {
          element.innerHTML = `${text}: <span style="background: ${colors[style]}; border-radius: 5px; padding: 4px; padding-left: 8px; padding-right: 8px;">${value}</span>`;
        } else {
          element.innerText = text;
        }
        for (const key in labelStyle) {
          element.style[key] = labelStyle[key];
        }
        return element;
      }
    };
    exports.default = Overlay;
  }
});

// dist/render/video.js
var require_video = __commonJS({
  "dist/render/video.js"(exports) {
    "use strict";
    var __importDefault = exports && exports.__importDefault || function(mod) {
      return mod && mod.__esModule ? mod : { "default": mod };
    };
    Object.defineProperty(exports, "__esModule", { value: true });
    var overlay_1 = __importDefault(require_overlay());
    var VideoComponent = class {
      constructor(player) {
        this._player = player;
        this._overlay = new overlay_1.default(this, this._player);
      }
      create(stream) {
        const videoElement = document.createElement("video");
        videoElement.srcObject = stream;
        videoElement.autoplay = true;
        videoElement.muted = true;
        videoElement.playsInline = true;
        videoElement.style.width = "100%";
        videoElement.style.height = "100%";
        videoElement.style.objectFit = "contain";
        videoElement.style.backgroundColor = "black";
        videoElement.style.touchAction = "none";
        const element = document.getElementById(this._player.getElementId());
        if (element === null) {
          return;
        }
        this._element = videoElement;
        element.appendChild(this._element);
        const isStatic = getComputedStyle(element).position === "static" ? true : false;
        if (isStatic === true) {
          element.style.position = "relative";
        }
        this._element.requestVideoFrameCallback(this.processVideoMetadata.bind(this));
      }
      processVideoMetadata(timestamp, data) {
        if (this._element === void 0) {
          return;
        }
        this._element.requestVideoFrameCallback(this.processVideoMetadata.bind(this));
        this._player._channels.input.queueMetadataFrame({
          serverDataKey: data.rtpTimestamp,
          firstFramePacketArrivalTimeMs: data.receiveTime,
          frameSubmittedTimeMs: data.receiveTime,
          frameDecodedTimeMs: data.expectedDisplayTime,
          frameRenderedTimeMs: data.expectedDisplayTime
        });
      }
      getElement() {
        return this._element;
      }
      toggleDebugOverlay() {
        this._overlay.toggleDebug();
      }
      destroy() {
        const streamHolder = document.getElementById(this._player.getElementId());
        const element = streamHolder === null || streamHolder === void 0 ? void 0 : streamHolder.querySelector("video");
        if (this._overlay !== void 0) {
          this._overlay.destroy();
        }
        if (element) {
          element.remove();
        }
      }
    };
    exports.default = VideoComponent;
  }
});

// dist/render/audio.js
var require_audio = __commonJS({
  "dist/render/audio.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var AudioComponent = class {
      constructor(player) {
        this._player = player;
      }
      create(stream) {
        const audioElement = document.createElement("audio");
        audioElement.srcObject = stream;
        audioElement.autoplay = true;
        audioElement.muted = false;
        this._element = audioElement;
        const element = document.getElementById(this._player.getElementId());
        if (element === null) {
          return;
        }
        element.appendChild(this._element);
      }
      getElement() {
        return this._element;
      }
      destroy() {
        const streamHolder = document.getElementById(this._player.getElementId());
        const element = streamHolder === null || streamHolder === void 0 ? void 0 : streamHolder.querySelector("audio");
        if (element) {
          element.remove();
        }
      }
    };
    exports.default = AudioComponent;
  }
});

// dist/player.js
var require_player = __commonJS({
  "dist/player.js"(exports) {
    "use strict";
    var __importDefault = exports && exports.__importDefault || function(mod) {
      return mod && mod.__esModule ? mod : { "default": mod };
    };
    Object.defineProperty(exports, "__esModule", { value: true });
    var chat_1 = __importDefault(require_chat());
    var control_1 = __importDefault(require_control());
    var input_1 = __importDefault(require_input());
    var message_1 = __importDefault(require_message());
    var ice_1 = __importDefault(require_ice());
    var sdp_1 = __importDefault(require_sdp());
    var stats_1 = __importDefault(require_stats());
    var video_1 = __importDefault(require_video());
    var audio_1 = __importDefault(require_audio());
    var xCloudPlayer = class {
      constructor(elementId, options = {}) {
        this._peerConnection = new RTCPeerConnection({});
        this._channels = {
          chat: new chat_1.default(this),
          control: new control_1.default(this),
          input: new input_1.default(this),
          message: new message_1.default(this)
        };
        this._config = {
          audio_mono: false,
          audio_bitrate: 0,
          video_bitrate: 0,
          keyframe_interval: 5
        };
        this._isDestoyed = false;
        this._sdpHelper = new sdp_1.default(this);
        this._iceHelper = new ice_1.default(this);
        this._statsHelper = new stats_1.default(this);
        this._sdpHandler = () => {
        };
        this._elementId = elementId;
        this._config = {
          ...this._config,
          ...options
        };
        this._peerConnection.addTransceiver("audio", { direction: "sendrecv" });
        const videoTransceiver = this._peerConnection.addTransceiver("video", { direction: "recvonly" });
        videoTransceiver.setCodecPreferences(this._sdpHelper.getDefaultCodecPreferences());
        this._peerConnection.ontrack = (event) => {
          if (event.track.kind === "video") {
            this._videoComponent = new video_1.default(this);
            this._videoComponent.create(event.streams[0]);
          } else if (event.track.kind === "audio") {
            this._audioComponent = new audio_1.default(this);
            this._audioComponent.create(event.streams[0]);
          } else {
            console.log("[xPlayer] Detected an unknown stream type: ", event.track.kind);
          }
        };
      }
      getElementId() {
        return this._elementId;
      }
      onConnectionStateChange(callback) {
        this._peerConnection.onconnectionstatechange = () => {
          callback(this._peerConnection.connectionState);
        };
      }
      setChatSdpHandler(callback) {
        this._sdpHandler = callback;
      }
      createOffer() {
        return new Promise((resolve, reject) => {
          this._peerConnection.createOffer({
            offerToReceiveAudio: true,
            offerToReceiveVideo: true
          }).then((offer) => {
            const playerOffer = this._sdpHelper.setLocalSDP(offer);
            this._peerConnection.setLocalDescription(playerOffer);
            resolve(playerOffer);
          }).catch((error) => {
            reject(error);
          });
        });
      }
      setRemoteOffer(sdpRemote) {
        const finalSdp = this._sdpHelper.setRemoteSDP(sdpRemote);
        try {
          this._peerConnection.setRemoteDescription({
            type: "answer",
            sdp: finalSdp
          });
        } catch (e) {
          console.log("[xPlayer] setRemoteOffer() Remote SDP is not valid:", sdpRemote, e);
        }
      }
      getIceCandidates() {
        return this._iceHelper.getCandidates();
      }
      setRemoteIceCandidates(candidates) {
        this._iceHelper.setRemoteCandidates(candidates);
      }
      getVideoElement() {
        if (this._videoComponent) {
          return this._videoComponent.getElement();
        } else {
          return void 0;
        }
      }
      getAudioElement() {
        if (this._audioComponent) {
          return this._audioComponent.getElement();
        } else {
          return void 0;
        }
      }
      toggleDebugOverlay() {
        if (this._videoComponent) {
          this._videoComponent.toggleDebugOverlay();
        }
      }
      getStats() {
        return this._statsHelper;
      }
      destroy() {
        if (this._isDestoyed === false) {
          this._peerConnection.close();
          if (this._peerConnection.onconnectionstatechange) {
            this._peerConnection.onconnectionstatechange(new Event("connectionstatechanged"));
          }
          for (const channel in this._channels) {
            this._channels[channel].destroy();
          }
          if (this._videoComponent) {
            this._videoComponent.destroy();
          }
          if (this._audioComponent) {
            this._audioComponent.destroy();
          }
          this._isDestoyed = true;
        } else {
          console.log("Cannot destroy because the player is already destroyed.");
        }
      }
    };
    exports.default = xCloudPlayer;
  }
});

// dist/lib/stream.js
var require_stream = __commonJS({
  "dist/lib/stream.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var Stream = class {
      constructor(apiClient, response) {
        this._apiClient = apiClient;
        this._sessionId = response.sessionId;
        this._sessionPath = response.sessionPath;
        this._state = "New";
      }
      getSessionId() {
        return this._sessionId;
      }
      getState() {
        return this._state;
      }
      getSessionPath() {
        return "/" + this._sessionPath;
      }
      waitForState(desiredState) {
        this._waitInterval = setInterval(() => {
          this.refreshState().then((state) => {
            if (state === desiredState) {
              clearInterval(this._waitInterval);
            }
          }).catch((error) => {
            console.error("Failed to refresh state of stream:", error);
          });
        }, 500);
      }
      refreshState() {
        return new Promise((resolve, reject) => {
          this._apiClient.get(this.getSessionPath() + "/state").then((response) => {
            const fireReadyToConnect = this._state !== "ReadyToConnect" && response.state === "ReadyToConnect" ? true : false;
            const fireProvisioned = this._state !== "Provisioned" && response.state === "Provisioned" ? true : false;
            this._state = response.state;
            resolve(this.getState());
            if (fireReadyToConnect === true) {
              this.onReadyToConnect(this);
            }
            if (fireProvisioned === true) {
              this.onProvisioned(this);
            }
          }).catch((error) => {
            this.onError(this);
            reject(error);
          });
        });
      }
      onReadyToConnect(stream) {
        return stream;
      }
      onProvisioned(stream) {
        return stream;
      }
      onError(stream) {
        return stream;
      }
      sendSDPOffer(sdpOffer) {
        return new Promise((resolve, reject) => {
          const body = JSON.stringify({
            "messageType": "offer",
            "sdp": sdpOffer.sdp,
            "requestId": "1",
            "configuration": {
              "chatConfiguration": {
                "bytesPerSample": 2,
                "expectedClipDurationMs": 20,
                "format": {
                  "codec": "opus",
                  "container": "webm"
                },
                "numChannels": 1,
                "sampleFrequencyHz": 24e3
              },
              "chat": {
                "minVersion": 1,
                "maxVersion": 1
              },
              "control": {
                "minVersion": 1,
                "maxVersion": 3
              },
              "input": {
                "minVersion": 1,
                "maxVersion": 9
              },
              "message": {
                "minVersion": 1,
                "maxVersion": 1
              },
              "reliableinput": {
                "minVersion": 9,
                "maxVersion": 9
              },
              "unreliableinput": {
                "minVersion": 9,
                "maxVersion": 9
              }
            }
          });
          this._apiClient.post(this.getSessionPath() + "/sdp", body, { "Content-Type": "application/json", "Accept": "application/json" }).then(() => {
            this.waitForSdpResponse().then((sdpResponse) => {
              resolve(sdpResponse);
            }).catch((error) => {
              reject(error);
            });
          }).catch((error) => {
            reject(error);
          });
        });
      }
      sendChatSDPOffer(sdpOffer) {
        return new Promise((resolve, reject) => {
          const body = JSON.stringify({
            "messageType": "offer",
            "requestId": 2,
            "sdp": sdpOffer.sdp,
            "configuration": {
              "isMediaStreamsChatRenegotiation": true
            }
          });
          this._apiClient.post(this.getSessionPath() + "/sdp", body, { "Content-Type": "application/json", "Accept": "application/json" }).then(() => {
            this.waitForSdpResponse().then((sdpResponse) => {
              resolve(sdpResponse);
            }).catch((error) => {
              reject(error);
            });
          }).catch((error) => {
            reject(error);
          });
        });
      }
      waitForSdpResponse() {
        return new Promise((resolve) => {
          const checkInterval = setInterval(() => {
            this._apiClient.get(this.getSessionPath() + "/sdp").then((sdpResponse) => {
              if (sdpResponse.status !== 204) {
                resolve(sdpResponse);
                clearInterval(checkInterval);
              }
            }).catch(() => {
            });
          }, 500);
        });
      }
      sendIceCandidates(candidates) {
        return new Promise((resolve, reject) => {
          this._apiClient.post(this.getSessionPath() + "/ice", JSON.stringify({ candidates }), { "Content-Type": "application/json", "Accept": "application/json" }).then(() => {
            this.waitForIceResponse().then((iceResponse) => {
              resolve(iceResponse);
            }).catch((error) => {
              reject(error);
            });
          }).catch((error) => {
            reject(error);
          });
        });
      }
      waitForIceResponse() {
        return new Promise((resolve) => {
          const checkInterval = setInterval(() => {
            this._apiClient.get(this.getSessionPath() + "/ice").then((iceResponse) => {
              if (iceResponse.status !== 204) {
                resolve(iceResponse);
                clearInterval(checkInterval);
              }
            }).catch(() => {
            });
          }, 1e3);
        });
      }
      sendKeepalive() {
        return new Promise((resolve, reject) => {
          this._apiClient.post(this.getSessionPath() + "/keepalive", "").then((keepaliveResponse) => {
            resolve(keepaliveResponse);
          }).catch((error) => {
            reject({ error });
          });
        });
      }
      sendMSALAuth(userToken) {
        return this._apiClient.post(this.getSessionPath() + "/connect", JSON.stringify({
          "userToken": userToken
        }), { "Content-Type": "application/json", "Accept": "application/json" });
      }
      stop() {
        return new Promise((resolve, reject) => {
          this._apiClient.delete(this.getSessionPath()).then(() => {
            resolve({ status: "ok" });
          }).catch((error) => {
            reject(error);
          });
        });
      }
    };
    exports.default = Stream;
  }
});

// dist/apiclient.js
var require_apiclient = __commonJS({
  "dist/apiclient.js"(exports) {
    "use strict";
    var __importDefault = exports && exports.__importDefault || function(mod) {
      return mod && mod.__esModule ? mod : { "default": mod };
    };
    Object.defineProperty(exports, "__esModule", { value: true });
    var stream_1 = __importDefault(require_stream());
    var xCloudApiClient = class {
      constructor(config = {}) {
        this._config = {
          locale: "en-US",
          token: "",
          host: "",
          force_1080p: true
        };
        this._config = { ...this._config, ...config };
      }
      getBaseHost() {
        if (this._config.host !== "") {
          return this._config.host;
        } else {
          return "";
        }
      }
      getConfig() {
        return this._config;
      }
      getConsoles() {
        return this.get("/v6/servers/home");
      }
      startStream(type, titleId) {
        return new Promise((resolve, reject) => {
          this.post("/v5/sessions/" + type + "/play", JSON.stringify({
            clientSessionId: "",
            titleId: type === "cloud" ? titleId : "",
            systemUpdateGroup: "",
            settings: {
              nanoVersion: "V3;WebrtcTransport.dll",
              enableOptionalDataCollection: false,
              enableTextToSpeech: false,
              highContrast: 0,
              locale: this._config.locale,
              useIceConnection: false,
              timezoneOffsetMinutes: 120,
              sdkType: "web",
              osName: "windows"
            },
            serverId: type === "home" ? titleId : "",
            fallbackRegionNames: []
          })).then((response) => {
            const stream = new stream_1.default(this, response);
            resolve(stream);
          }).catch((error) => {
            reject(error);
          });
        });
      }
      get(url, headers = {}) {
        return new Promise((resolve, reject) => {
          const deviceInfo = this.getDeviceInfo();
          fetch(this.getBaseHost() + url, {
            headers: {
              "Accept": "application/json",
              "Content-Type": "application/json",
              "X-Gssv-Client": "XboxComBrowser",
              "X-MS-Device-Info": deviceInfo,
              ...this._config.token !== "" ? { "Authorization": "Bearer " + this._config.token } : {},
              ...headers
            }
          }).then((response) => {
            response.json().then((data) => {
              resolve(data);
            }).catch((error) => {
              if (response.status >= 200 && response.status <= 299) {
                resolve({ status: response.status });
              } else {
                reject({ error });
              }
            });
          });
        });
      }
      post(url, body, headers = {}) {
        return new Promise((resolve, reject) => {
          const deviceInfo = this.getDeviceInfo();
          fetch(this.getBaseHost() + url, {
            method: "POST",
            headers: {
              "Accept": "application/json",
              "Content-Type": "application/json",
              "X-Gssv-Client": "XboxComBrowser",
              "X-MS-Device-Info": deviceInfo,
              ...this._config.token !== "" ? { "Authorization": "Bearer " + this._config.token } : {},
              ...headers
            },
            body
          }).then((response) => {
            response.json().then((data) => {
              resolve(data);
            }).catch((error) => {
              if (response.status >= 200 && response.status <= 299) {
                resolve({ status: response.status });
              } else {
                reject({ error });
              }
            });
          });
        });
      }
      delete(url, headers = {}) {
        return new Promise((resolve, reject) => {
          const deviceInfo = this.getDeviceInfo();
          fetch(this.getBaseHost() + url, {
            method: "DELETE",
            headers: {
              "Accept": "application/json",
              "Content-Type": "application/json",
              "X-Gssv-Client": "XboxComBrowser",
              "X-MS-Device-Info": deviceInfo,
              ...this._config.token !== "" ? { "Authorization": "Bearer " + this._config.token } : {},
              ...headers
            }
          }).then((response) => {
            response.json().then((data) => {
              resolve(data);
            }).catch((error) => {
              if (response.status >= 200 && response.status <= 299) {
                resolve({ status: response.status });
              } else {
                reject({ error });
              }
            });
          });
        });
      }
      getDeviceInfo() {
        return JSON.stringify({
          "appInfo": {
            "env": {
              // 'clientAppId': 'Microsoft.GamingApp',
              // 'clientAppType': 'native',
              // 'clientAppVersion': '2203.1001.4.0',
              // 'clientSdkVersion': '8.5.2',
              // 'httpEnvironment': 'prod',
              // 'sdkInstallId': '',
              "clientAppId": "www.xbox.com",
              "clientAppType": "browser",
              "clientAppVersion": "21.1.98",
              "clientSdkVersion": "8.5.3",
              "httpEnvironment": "prod",
              "sdkInstallId": ""
            }
          },
          "dev": {
            "hw": {
              "make": "Microsoft",
              // 'model': 'Surface Pro',
              "model": "unknown",
              // 'sdktype': 'native',
              "sdktype": "web"
            },
            "os": {
              "name": this._config.force_1080p === true ? "windows" : "android",
              "ver": "22631.2715",
              "platform": "desktop"
            },
            "displayInfo": {
              "dimensions": {
                "widthInPixels": 1920,
                "heightInPixels": 1080
              },
              "pixelDensity": {
                "dpiX": 2,
                "dpiY": 2
              }
            },
            "browser": {
              "browserName": "chrome",
              "browserVersion": "119.0"
            }
          }
        });
      }
      // startSession(type:'home'|'cloud', sessionId){
      //     return new Promise((resolve, reject) => {
      //         const deviceInfo = JSON.stringify({
      //             'appInfo': {
      //                 'env': {
      //                     'clientAppId': 'Microsoft.GamingApp',
      //                     'clientAppType': 'native',
      //                     'clientAppVersion': '2203.1001.4.0',
      //                     'clientSdkVersion': '8.5.2',
      //                     'httpEnvironment': 'prod',
      //                     'sdkInstallId': '',
      //                 },
      //             },
      //             'dev': {
      //                 'hw': {
      //                     'make': 'Microsoft',
      //                     'model': 'Surface Pro',
      //                     'sdktype': 'native',
      //                 },
      //                 'os': {
      //                     'name': 'Windows 11',
      //                     'ver': '22631.2715',
      //                     'platform': 'desktop',
      //                 },
      //                 'displayInfo': {
      //                     'dimensions': {
      //                         'widthInPixels': 1920,
      //                         'heightInPixels': 1080,
      //                     },
      //                     'pixelDensity': {
      //                         'dpiX': 1,
      //                         'dpiY': 1,
      //                     },
      //                 },
      //             },
      //         })
      //         this.readBody(fetch(this.getBaseHost()+'/v5/sessions/'+type+'/play', {
      //             method: 'POST',
      //             headers: {
      //                 'Accept': 'application/json',
      //                 'Content-Type': 'application/json',
      //                 'X-MS-Device-Info': deviceInfo,
      //                 ...(this._config.token !== '' ? { 'Authorization': 'Bearer '+this._config.token } : {})
      //             },
      //             body: JSON.stringify({
      //                 clientSessionId: '',
      //                 titleId: (type === 'cloud') ? sessionId : '',
      //                 systemUpdateGroup: '',
      //                 settings: {
      //                     nanoVersion: 'V3;WebrtcTransport.dll',
      //                     enableTextToSpeech: false,
      //                     highContrast: 0,
      //                     locale: this._config.locale,
      //                     useIceConnection: false,
      //                     timezoneOffsetMinutes: 120,
      //                     sdkType: 'web',
      //                     osName: 'windows',
      //                 },
      //                 serverId: (type === 'home') ? sessionId : '',
      //                 fallbackRegionNames: [],
      //             }),
      //         })).then((response) => {
      //             console.log('Started streaming session:', response.sessionId)
      //             this.setSessionId(response.sessionId)
      //             this.waitState().then(() => {
      //                 this.readBody(fetch(this.getBaseHost()+'/v5/sessions/home/'+ this.sessionId +'/configuration')).then((configuration) => {
      //                     resolve(configuration)
      //                 }).catch((error) => {
      //                     reject(error)
      //                 })
      //             }).catch((error) => {
      //                 reject(error)
      //             })
      //         }).catch((error) => {
      //             reject(error)
      //         })
      //     })
      // }
      // waitState(){
      //     return new Promise((resolve, reject) => {
      //         this.readBody(fetch(this.getBaseHost()+'/v5/sessions/home/'+ this.sessionId +'/state')).then((state) => {
      //             switch(state.state){
      //                 case 'Provisioned':
      //                     resolve(state)
      //                     break
      //                 case 'Provisioning':
      //                     setTimeout(() => {
      //                         this.waitState().then((state) => {
      //                             resolve(state)
      //                         }).catch((error) => {
      //                             reject(error)
      //                         })
      //                     }, 2000)
      //                     break
      //                 default:
      //                     console.log('unknown state:', state)
      //                     break
      //             }
      //         }).catch((error) => {
      //             reject(error)
      //         })
      //     })
      // }
      // sendSDPOffer(sdpOffer){
      //     return new Promise((resolve, reject) => {
      //         fetch(this.getBaseHost()+'/v5/sessions/home/'+this.sessionId+'/sdp', {
      //             method: 'POST',
      //             headers: {
      //                 'Accept': 'application/json',
      //                 'Content-Type': 'application/json',
      //                 ...(this._config.token !== '' ? { 'Authorization': 'Bearer '+this._config.token } : {})
      //             },
      //             body: JSON.stringify({
      //                 'messageType':'offer',
      //                 'sdp': sdpOffer.sdp,
      //                 'configuration':{
      //                     'chatConfiguration':{
      //                         'bytesPerSample':2,
      //                         'expectedClipDurationMs':20,
      //                         'format':{
      //                             'codec':'opus',
      //                             'container':'webm',
      //                         },
      //                         'numChannels':1,
      //                         'sampleFrequencyHz':24000,
      //                     },
      //                     'chat':{
      //                         'minVersion':1,
      //                         'maxVersion':1,
      //                     },
      //                     'control':{
      //                         'minVersion':1,
      //                         'maxVersion':3,
      //                     },
      //                     'input':{
      //                         'minVersion':1,
      //                         'maxVersion':8,
      //                     },
      //                     'message':{
      //                         'minVersion':1,
      //                         'maxVersion':1,
      //                     },
      //                 },
      //             }),
      //         }).then(() => {
      //             this.readBody(fetch(this.getBaseHost()+'/v5/sessions/home/'+this.sessionId+'/sdp')).then(sdpResponse => {
      //                 if(sdpResponse === 'retry'){
      //                     const checkInterval = setInterval(() => {
      //                         this.readBody(fetch(this.getBaseHost()+'/v5/sessions/home/'+this.sessionId+'/sdp')).then(sdpResponse => {
      //                             if(sdpResponse !== 'retry'){
      //                                 resolve(sdpResponse)
      //                                 clearInterval(checkInterval)
      //                             }
      //                         }).catch((error) => {
      //                             reject(error)
      //                             clearInterval(checkInterval)
      //                         })
      //                     }, 1000)
      //                 }
      //                 resolve(sdpResponse)
      //             }).catch((error) => {
      //                 reject(error)
      //             })
      //         }).catch((error) => {
      //             reject(error)
      //         })
      //     })
      // }
      // sendSDPChatOffer(sdpOffer){
      //     return new Promise((resolve, reject) => {
      //         fetch(this.getBaseHost()+'/v5/sessions/home/'+this.sessionId+'/sdp', {
      //             method: 'POST',
      //             headers: {
      //                 'Accept': 'application/json',
      //                 'Content-Type': 'application/json',
      //                 ...(this._config.token !== '' ? { 'Authorization': 'Bearer '+this._config.token } : {})
      //             },
      //             body: JSON.stringify({
      //                 'messageType':'offer',
      //                 'requestId': 2,
      //                 'sdp': sdpOffer.sdp,
      //                 'configuration':{
      //                     'isMediaStreamsChatRenegotiation': true,
      //                 },
      //             }),
      //         }).then(() => {
      //             this.readBody(fetch(this.getBaseHost()+'/v5/sessions/home/'+this.sessionId+'/sdp')).then(sdpResponse => {
      //                 if(sdpResponse === 'retry'){
      //                     const checkInterval = setInterval(() => {
      //                         this.readBody(fetch(this.getBaseHost()+'/v5/sessions/home/'+this.sessionId+'/sdp')).then(sdpResponse => {
      //                             if(sdpResponse !== 'retry'){
      //                                 resolve(sdpResponse)
      //                                 clearInterval(checkInterval)
      //                             }
      //                         }).catch((error) => {
      //                             reject(error)
      //                             clearInterval(checkInterval)
      //                         })
      //                     }, 1000)
      //                 }
      //                 resolve(sdpResponse)
      //             }).catch((error) => {
      //                 reject(error)
      //             })
      //         }).catch((error) => {
      //             reject(error)
      //         })
      //     })
      // }
      // sendICECandidates(iceCandidates){
      //     return new Promise((resolve, reject) => {
      //         fetch(this.getBaseHost()+'/v5/sessions/home/'+this.sessionId+'/ice', {
      //             method: 'POST',
      //             headers: {
      //                 'Accept': 'application/json',
      //                 'Content-Type': 'application/json',
      //                 ...(this._config.token !== '' ? { 'Authorization': 'Bearer '+this._config.token } : {})
      //             },
      //             body: JSON.stringify({
      //                 iceCandidates,
      //             }),
      //         }).then(() => {
      //             this.readBody(fetch(this.getBaseHost()+'/v5/sessions/home/'+this.sessionId+'/ice')).then(iceResponse => {
      //                 resolve(iceResponse)
      //             }).catch((error) => {
      //                 reject(error)
      //             })
      //         }).catch((error) => {
      //             reject(error)
      //         })
      //     })
      // }
      readBody(fetchparam) {
        return new Promise((resolve, reject) => {
          fetchparam.then((response) => {
            if (response.status === 204) {
              resolve("retry");
            } else {
              response.json().then((data) => {
                resolve(data);
              }).catch((error) => {
                reject({ error });
              });
            }
          });
        });
      }
    };
    exports.default = xCloudApiClient;
  }
});

// dist/input/mousekeyboard.js
var require_mousekeyboard = __commonJS({
  "dist/input/mousekeyboard.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var MouseKeyboard = class {
      constructor(index) {
        this._listener = {
          keyDown: this.onKeyDown.bind(this),
          keyUp: this.onKeyUp.bind(this),
          pointerMove: this.onPointerMove.bind(this),
          pointerClick: this.onPointerClick.bind(this),
          pointerScroll: this.onPointerScroll.bind(this),
          lockMouseKeyboard: this.lockMouseKeyboard.bind(this)
        };
        this._index = index;
      }
      attach(xCloudPlayer) {
        var _a, _b, _c, _d, _e, _f;
        this._player = xCloudPlayer;
        this._player._channels.control.sendGamepadState(this._index, true, this);
        if (this._player.getVideoElement() === void 0) {
          console.log("[MKB] VideoComponent is not attached. this._player._videoComponent is:", this._player.getVideoElement());
          return;
        } else {
          (_a = this._player.getVideoElement()) === null || _a === void 0 ? void 0 : _a.addEventListener("pointermove", this._listener.pointerMove);
          (_b = this._player.getVideoElement()) === null || _b === void 0 ? void 0 : _b.addEventListener("pointerdown", this._listener.pointerClick);
          (_c = this._player.getVideoElement()) === null || _c === void 0 ? void 0 : _c.addEventListener("pointerup", this._listener.pointerClick);
          (_d = this._player.getVideoElement()) === null || _d === void 0 ? void 0 : _d.addEventListener("wheel", this._listener.pointerScroll);
          (_e = this._player.getVideoElement()) === null || _e === void 0 ? void 0 : _e.addEventListener("click", this._listener.lockMouseKeyboard);
          window.addEventListener("keydown", this._listener.keyDown);
          window.addEventListener("keyup", this._listener.keyUp);
          (_f = this._player.getVideoElement()) === null || _f === void 0 ? void 0 : _f.addEventListener("contextmenu", (event) => {
            event.preventDefault();
          });
        }
      }
      detach() {
        var _a, _b, _c, _d, _e;
        if (this._player === void 0) {
          console.log("[MKB] Player is not attached. this._player is:", this._player);
          return;
        }
        this._player._channels.control.sendGamepadState(this._index, false);
        window.removeEventListener("keydown", this._listener.keyDown);
        window.removeEventListener("keyup", this._listener.keyUp);
        (_a = this._player.getVideoElement()) === null || _a === void 0 ? void 0 : _a.removeEventListener("pointermove", this._listener.pointerMove);
        (_b = this._player.getVideoElement()) === null || _b === void 0 ? void 0 : _b.removeEventListener("pointerdown", this._listener.pointerClick);
        (_c = this._player.getVideoElement()) === null || _c === void 0 ? void 0 : _c.removeEventListener("pointerup", this._listener.pointerClick);
        (_d = this._player.getVideoElement()) === null || _d === void 0 ? void 0 : _d.removeEventListener("wheel", this._listener.pointerScroll);
        (_e = this._player.getVideoElement()) === null || _e === void 0 ? void 0 : _e.removeEventListener("click", this._listener.lockMouseKeyboard);
      }
      onPointerMove(event) {
        var _a;
        (_a = this._player) === null || _a === void 0 ? void 0 : _a._channels.input.queueMouseFrame({
          X: event.movementX * 2,
          Y: event.movementY * 2,
          WheelX: 0,
          WheelY: 0,
          Buttons: event.buttons,
          Relative: 0
          // 0 = Relative, 1 = Absolute
        });
      }
      onPointerClick(event) {
        var _a;
        (_a = this._player) === null || _a === void 0 ? void 0 : _a._channels.input.queueMouseFrame({
          X: event.movementX * 2,
          Y: event.movementY * 2,
          WheelX: 0,
          WheelY: 0,
          Buttons: event.buttons,
          Relative: 0
          // 0 = Relative, 1 = Absolute
        });
      }
      onPointerScroll(event) {
        console.log("[MKB] Pointer scrolled:", event);
      }
      onKeyDown(event) {
        var _a;
        (_a = this._player) === null || _a === void 0 ? void 0 : _a._channels.input.queueKeyboardFrame({
          key: event.key,
          keyCode: event.keyCode,
          pressed: true
        });
        event.preventDefault();
      }
      onKeyUp(event) {
        var _a;
        (_a = this._player) === null || _a === void 0 ? void 0 : _a._channels.input.queueKeyboardFrame({
          key: event.key,
          keyCode: event.keyCode,
          pressed: false
        });
      }
      lockMouseKeyboard() {
        var _a, _b;
        if (this._player === void 0 || this._player.getVideoElement() === void 0) {
          console.log("[MKB] Player or VideoComponent is not attached. Failed to lock Mouse & Keyboard because there is nothing to lock for.");
          return;
        }
        const promise = (_b = (_a = this._player) === null || _a === void 0 ? void 0 : _a.getVideoElement()) === null || _b === void 0 ? void 0 : _b.requestPointerLock({
          unadjustedMovement: true
        });
        if (promise === void 0) {
          console.log("[MKB] Failed to lock Mouse & Keyboard because the requestPointerLock() is undefined");
          return;
        }
        if ("keyboard" in navigator && "lock" in navigator.keyboard) {
          document.body.requestFullscreen().then(() => {
            navigator.keyboard.lock();
          });
        } else {
          console.log("[MKB] Keyboard lock is not supported. Error:", "NotSupportedError");
          return;
        }
        promise.then(() => {
          console.log("[MKB] pointer is locked");
        }).catch((error) => {
          if (error.name === "NotSupportedError") {
            console.log("[MKB] Mouse pointer lock is not supported. Error:", "NotSupportedError");
          }
        });
      }
    };
    exports.default = MouseKeyboard;
  }
});

// dist/input/touch.js
var require_touch = __commonJS({
  "dist/input/touch.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    var Touch = class {
      constructor(index) {
        this._pointerEvents = {};
        this._lastPointerId = -1;
        this._mouseDown = false;
        this._listener = {
          onPointer: this.onPointer.bind(this)
        };
        this._index = index;
      }
      attach(xCloudPlayer) {
        var _a, _b, _c;
        this._player = xCloudPlayer;
        this._player._channels.control.sendGamepadState(this._index, true, this);
        if (this._player.getVideoElement() === void 0) {
          console.log("VideoComponent is not attached. this._player._videoComponent is:", this._player.getVideoElement());
          return;
        } else {
          (_a = this._player.getVideoElement()) === null || _a === void 0 ? void 0 : _a.addEventListener("pointermove", this._listener.onPointer, { passive: false });
          (_b = this._player.getVideoElement()) === null || _b === void 0 ? void 0 : _b.addEventListener("pointerdown", this._listener.onPointer, { passive: false });
          (_c = this._player.getVideoElement()) === null || _c === void 0 ? void 0 : _c.addEventListener("pointerup", this._listener.onPointer, { passive: false });
        }
      }
      detach() {
        var _a, _b, _c;
        if (this._player === void 0) {
          console.log("Player is not attached. this._player is:", this._player);
          return;
        }
        this._player._channels.control.sendGamepadState(this._index, false);
        (_a = this._player.getVideoElement()) === null || _a === void 0 ? void 0 : _a.removeEventListener("pointermove", this._listener.onPointer);
        (_b = this._player.getVideoElement()) === null || _b === void 0 ? void 0 : _b.removeEventListener("pointerdown", this._listener.onPointer);
        (_c = this._player.getVideoElement()) === null || _c === void 0 ? void 0 : _c.removeEventListener("pointerup", this._listener.onPointer);
      }
      onPointer(event) {
        var _a;
        this._lastPointerId = event.pointerId;
        if (event.pointerType === "mouse" && event.type === "pointerdown") {
          this._mouseDown = true;
        }
        if (event.pointerType === "mouse" && event.type === "pointerup") {
          this._mouseDown = false;
        }
        if (event.pointerType === "mouse" && event.type === "pointermove" && this._mouseDown === false) {
        } else {
          (_a = this._player) === null || _a === void 0 ? void 0 : _a._channels.input.queuePointerFrame({
            events: [event]
          });
        }
        event.preventDefault();
      }
    };
    exports.default = Touch;
  }
});

// dist/library.js
var require_library = __commonJS({
  "dist/library.js"(exports) {
    "use strict";
    var __importDefault = exports && exports.__importDefault || function(mod) {
      return mod && mod.__esModule ? mod : { "default": mod };
    };
    Object.defineProperty(exports, "__esModule", { value: true });
    var player_1 = __importDefault(require_player());
    var apiclient_1 = __importDefault(require_apiclient());
    var gamepad_1 = __importDefault(require_gamepad());
    var mousekeyboard_1 = __importDefault(require_mousekeyboard());
    var touch_1 = __importDefault(require_touch());
    exports.default = {
      Player: player_1.default,
      ApiClient: apiclient_1.default,
      Gamepad: gamepad_1.default,
      MouseKeyboard: mousekeyboard_1.default,
      Touch: touch_1.default
    };
  }
});

// entry.js
var lib = require_library().default;
var Player = lib.Player;
var ApiClient = lib.ApiClient;
var Gamepad = lib.Gamepad;
export {
  ApiClient,
  Gamepad,
  Player
};
