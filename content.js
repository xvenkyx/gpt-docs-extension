console.log(
  "🔍 ChatGPT Capture: Content script loaded on",
  window.location.href
);

// Global state
const state = {
  lastCapturedMessage: "",
  lastCapturedMessageId: null,
  messageCount: 0,
  isExtensionActive: true,
  streamingTimeout: null,
  observer: null,
  currentUrl: window.location.href,
  isCurrentlyStreaming: false,
  streamingCheckInterval: null,
  consecutiveUnchangedCount: 0,
  MAX_UNCHANGED_CHECKS: 3, // If message doesn't change for 3 consecutive checks, consider it complete
  lastMessageLength: 0,
  currentStreamingMessageId: null,
  captureCooldown: 500, // Reduced for better streaming detection
};

// Detect URL changes (new conversation)
function checkForUrlChange() {
  if (window.location.href !== state.currentUrl) {
    console.log("🔄 New conversation detected, resetting state...");
    state.currentUrl = window.location.href;
    state.lastCapturedMessage = "";
    state.lastCapturedMessageId = null;
    state.lastMessageLength = 0;
    state.consecutiveUnchangedCount = 0;
    state.isCurrentlyStreaming = false;
    state.currentStreamingMessageId = null;
  }
}

// Enhanced message sending with streaming detection
function safeSendToBackground(messageData, isStreamingUpdate = false) {
  if (!state.isExtensionActive) return;

  try {
    // Add streaming metadata
    messageData.isStreamingUpdate = isStreamingUpdate;
    messageData.isFinal = !isStreamingUpdate;

    chrome.runtime.sendMessage(messageData, (response) => {
      if (chrome.runtime.lastError) {
        console.log("⚠️ Extension not available, will retry...");
        state.isExtensionActive = false;
      } else {
        console.log(`✅ ChatGPT response ${isStreamingUpdate ? 'updated' : 'captured'} and delivered`);
      }
    });
  } catch (error) {
    console.log("⚠️ Send error, will retry...");
    state.isExtensionActive = false;
  }
}

// Smart message capture with streaming detection
function smartCaptureMessage() {
  if (!state.isExtensionActive) {
    checkExtensionStatus();
    return;
  }

  // Check for URL changes (new conversation)
  checkForUrlChange();

  try {
    const assistantMessages = document.querySelectorAll(
      '[data-message-author-role="assistant"]'
    );

    console.log(
      `🔍 Found ${assistantMessages.length} assistant messages on page`
    );

    if (assistantMessages.length > 0) {
      const lastMessageElement = assistantMessages[assistantMessages.length - 1];
      const messageText = extractMessageText(lastMessageElement);
      const messageId = generateMessageId(lastMessageElement);

      // Skip if message is too short
      if (!messageText || messageText.length < 10) {
        console.log("📏 Message too short, skipping...");
        return;
      }

      // Check if this is a new message or an update to existing one
      const isNewMessage = messageId !== state.lastCapturedMessageId;
      const isSameMessageButUpdated = messageId === state.lastCapturedMessageId && 
                                     messageText !== state.lastCapturedMessage;
      
      const currentLength = messageText.length;
      const isGrowing = currentLength > state.lastMessageLength;
      const isComplete = isMessageComplete(messageText);

      console.log(`📊 Message Analysis:`, {
        id: messageId,
        isNew: isNewMessage,
        isUpdated: isSameMessageButUpdated,
        isGrowing: isGrowing,
        isComplete: isComplete,
        length: currentLength,
        prevLength: state.lastMessageLength,
        unchangedCount: state.consecutiveUnchangedCount
      });

      // Handle new message detection
      if (isNewMessage) {
        console.log("🆕 NEW MESSAGE DETECTED");
        state.lastCapturedMessageId = messageId;
        state.currentStreamingMessageId = messageId;
        state.lastMessageLength = currentLength;
        state.consecutiveUnchangedCount = 0;
        state.isCurrentlyStreaming = true;
        
        // Send initial capture as streaming update
        state.lastCapturedMessage = messageText;
        safeSendToBackground({
          action: "newChatMessage",
          content: messageText,
          role: "assistant",
          timestamp: new Date().toISOString(),
          url: window.location.href,
          messageId: messageId,
          isUpdate: false,
        }, true); // true = streaming update
        
        safeHighlightMessage(lastMessageElement);
        return;
      }

      // Handle streaming updates to existing message
      if (isSameMessageButUpdated && state.isCurrentlyStreaming) {
        if (isGrowing) {
          // Message is still growing - update it
          console.log("📈 Message growing, updating...");
          state.lastCapturedMessage = messageText;
          state.lastMessageLength = currentLength;
          state.consecutiveUnchangedCount = 0;
          
          safeSendToBackground({
            action: "newChatMessage",
            content: messageText,
            role: "assistant",
            timestamp: new Date().toISOString(),
            url: window.location.href,
            messageId: messageId,
            isUpdate: true,
          }, true); // true = streaming update
        } else {
          // Message length unchanged - increment counter
          state.consecutiveUnchangedCount++;
          console.log(`🔄 Message unchanged (${state.consecutiveUnchangedCount}/${state.MAX_UNCHANGED_CHECKS})`);
          
          // If unchanged for several checks and seems complete, finalize
          if (state.consecutiveUnchangedCount >= state.MAX_UNCHANGED_CHECKS || isComplete) {
            console.log("🏁 MESSAGE COMPLETE - Finalizing");
            state.isCurrentlyStreaming = false;
            state.consecutiveUnchangedCount = 0;
            
            // Send final version
            safeSendToBackground({
              action: "newChatMessage",
              content: messageText,
              role: "assistant",
              timestamp: new Date().toISOString(),
              url: window.location.href,
              messageId: messageId,
              isUpdate: true,
            }, false); // false = final version
            
            state.lastCapturedMessage = messageText;
          }
        }
      }

    } else {
      console.log("👀 No assistant messages found yet...");
    }
  } catch (error) {
    console.log("⚠️ Capture error, continuing...", error);
  }
}

// Improved completion detection
function isMessageComplete(text) {
  if (text.length < 20) return false;

  // Check for proper ending punctuation
  const hasProperEnding = /[.!?…]\s*$/.test(text);
  
  // Check if it doesn't end with trailing thought indicators
  const noTrailingThought = !/\.\.\.$|…$|\bbut\s*$|\bhowever\s*$|\band\s*$/i.test(text);
  
  // Check if the last sentence is reasonably complete
  const sentences = text.split(/[.!?]/);
  const lastSentence = sentences[sentences.length - 1]?.trim() || "";
  const lastSentenceComplete = lastSentence.length > 5 && lastSentence.length < 100;

  // Check for common ChatGPT completion patterns
  const hasCompletionPatterns = 
    /(best\s*of\s*luck|let\s*me\s*know|hope\s*this\s*helps|feel\s*free\s*to|any\s*other\s*questions)/i.test(text);

  return (hasProperEnding && noTrailingThought) || hasCompletionPatterns || lastSentenceComplete;
}

// Generate a stable ID for each message
function generateMessageId(messageElement) {
  try {
    // Use the message's position in the conversation for stable ID
    const allMessages = document.querySelectorAll('[data-message-author-role="assistant"]');
    const index = Array.from(allMessages).indexOf(messageElement);
    return `assistant-message-${index}`;
  } catch (error) {
    return `message-${Date.now()}`;
  }
}

// Message extraction (keep your existing function, it's good)
function extractMessageText(messageElement) {
  try {
    let contentElement = messageElement.querySelector('[data-message-author-role="assistant"]') || messageElement;

    // Look for the main content area
    const possibleContentSelectors = [
      ".markdown",
      '[class*="markdown"]',
      '[class*="Message"]',
      '[class*="text"]',
      "div > div > div",
    ];

    for (const selector of possibleContentSelectors) {
      const found = contentElement.querySelector(selector);
      if (found && found.textContent.trim().length > 0) {
        contentElement = found;
        break;
      }
    }

    const clone = contentElement.cloneNode(true);

    // Remove unwanted elements
    const unwantedSelectors = [
      "button",
      "svg",
      "img",
      '[role="button"]',
      '[class*="copy"]',
      '[class*="regenerate"]',
      '[class*="feedback"]',
      ".flex.justify-center",
      "div:has(button)",
      '[class*="icon"]',
    ];

    unwantedSelectors.forEach((selector) => {
      try {
        clone.querySelectorAll(selector).forEach((el) => el.remove());
      } catch (e) {
        // Ignore selector errors
      }
    });

    let text = clone.textContent || clone.innerText || "";

    // Clean up whitespace but preserve paragraphs
    text = text
      .replace(/\n\s*\n\s*\n/g, "\n\n")
      .replace(/[ \t]+/g, " ")
      .trim();

    // Remove common UI text artifacts
    const artifactsToRemove = [
      "Copy code",
      "Regenerate response",
      "Regenerate",
      "Stop generating",
      "Continue generating",
      "Thumbs up",
      "Thumbs down",
      "Copy",
      "Read aloud",
    ];

    artifactsToRemove.forEach((artifact) => {
      text = text.replace(new RegExp(artifact, "gi"), "");
    });

    text = text.replace(/\s+/g, " ").trim();

    return text;
  } catch (error) {
    console.error("❌ Error extracting message text:", error);
    return "";
  }
}

function safeHighlightMessage(element) {
  try {
    const originalBorder = element.style.border;
    element.style.border = "2px solid #10a37f";
    element.style.transition = "border 0.5s ease";

    setTimeout(() => {
      if (element && element.style) {
        element.style.border = originalBorder;
      }
    }, 1000);
  } catch (error) {
    // Silent fail
  }
}

// Enhanced observer for better streaming detection
function setupSmartObserver() {
  if (state.observer) {
    state.observer.disconnect();
  }

  state.observer = new MutationObserver((mutations) => {
    if (!state.isExtensionActive) return;

    let shouldCheck = false;
    let isLikelyStreaming = false;

    mutations.forEach((mutation) => {
      if (mutation.type === "childList") {
        mutation.addedNodes.forEach((node) => {
          if (node.nodeType === Node.ELEMENT_NODE) {
            if (node.querySelector && node.querySelector('[data-message-author-role="assistant"]')) {
              shouldCheck = true;
              isLikelyStreaming = true;
            }
          }
        });
      } else if (mutation.type === "characterData") {
        // Text content changed - likely streaming
        shouldCheck = true;
        isLikelyStreaming = true;
      }
    });

    if (shouldCheck) {
      if (state.streamingTimeout) {
        clearTimeout(state.streamingTimeout);
      }

      // Immediate check for streaming, delayed for new messages
      if (isLikelyStreaming && state.isCurrentlyStreaming) {
        state.streamingTimeout = setTimeout(smartCaptureMessage, 300);
      } else {
        state.streamingTimeout = setTimeout(smartCaptureMessage, 1000);
      }
    }
  });

  try {
    const mainContainer = document.querySelector("main") || document.body;
    state.observer.observe(mainContainer, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    console.log("👀 Smart observer active, watching for streaming messages...");
  } catch (error) {
    console.log("⚠️ Observer setup failed, using fallback...", error);
    state.checkInterval = setInterval(smartCaptureMessage, 2000);
  }
}

function checkExtensionStatus() {
  if (!chrome.runtime?.id) {
    state.isExtensionActive = false;
    console.log("⚠️ Extension context lost");
    return;
  }

  try {
    chrome.runtime.sendMessage({ action: "ping" }, (response) => {
      if (chrome.runtime.lastError) {
        state.isExtensionActive = false;
      } else {
        state.isExtensionActive = true;
      }
    });
  } catch (error) {
    state.isExtensionActive = false;
  }
}

function initializeSmartCapture() {
  console.log("🎯 Starting SMART ChatGPT message monitoring...");
  console.log("📝 Will capture streaming messages and replace until complete");

  checkExtensionStatus();
  setupSmartObserver();

  // Periodic check for missed messages
  state.checkInterval = setInterval(() => {
    checkExtensionStatus();
    smartCaptureMessage();
  }, 8000);

  // Initial captures
  setTimeout(smartCaptureMessage, 1000);
  setTimeout(smartCaptureMessage, 3000);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initializeSmartCapture);
} else {
  initializeSmartCapture();
}

// Utility functions for debugging
window.chatGPTRecovery = function () {
  console.log("🔄 Manual recovery triggered");
  state.isExtensionActive = true;
  state.lastCapturedMessage = "";
  state.lastCapturedMessageId = null;
  state.isCurrentlyStreaming = false;
  state.consecutiveUnchangedCount = 0;

  if (state.checkInterval) clearInterval(state.checkInterval);
  if (state.streamingTimeout) clearTimeout(state.streamingTimeout);
  if (state.observer) state.observer.disconnect();

  initializeSmartCapture();
};

window.chatGPTTest = function () {
  console.log("🧪 Manual test triggered");
  const assistantMessages = document.querySelectorAll('[data-message-author-role="assistant"]');
  console.log(`Found ${assistantMessages.length} assistant messages:`);
  assistantMessages.forEach((msg, index) => {
    const text = extractMessageText(msg);
    console.log(`${index + 1}. Length: ${text.length} chars, Complete: ${isMessageComplete(text)}`);
    console.log(`   Preview: ${text.substring(0, 100)}...`);
  });
  smartCaptureMessage();
};

console.log("✅ SMART ChatGPT monitoring active - will replace streaming messages until complete");
console.log("💡 Use chatGPTRecovery() if capture stops");
console.log("💡 Use chatGPTTest() to check messages");