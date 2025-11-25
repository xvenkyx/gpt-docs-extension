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
  MAX_UNCHANGED_CHECKS: 3,
  lastMessageLength: 0,
  currentStreamingMessageId: null,
  captureCooldown: 500,
  currentConversationId: generateConversationId(),
};

// Generate a unique ID for each conversation
function generateConversationId() {
  return "conv-" + Date.now() + "-" + Math.random().toString(36).substr(2, 9);
}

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
    state.currentConversationId = generateConversationId();
  }
}

// Enhanced message sending with rich text support
function safeSendToBackground(messageData, isStreamingUpdate = false) {
  if (!state.isExtensionActive) return;

  try {
    messageData.isStreamingUpdate = isStreamingUpdate;
    messageData.isFinal = !isStreamingUpdate;
    messageData.conversationId = state.currentConversationId;

    // CRITICAL CHANGE: Only replace content for FINAL complete messages
    messageData.shouldReplaceAllContent =
      !isStreamingUpdate && isMessageComplete(messageData.content);

    chrome.runtime.sendMessage(messageData, (response) => {
      if (chrome.runtime.lastError) {
        console.log("⚠️ Extension not available, will retry...");
        state.isExtensionActive = false;
      } else {
        console.log(
          `✅ ChatGPT response ${
            isStreamingUpdate ? "updated" : "captured"
          } and delivered`
        );
      }
    });
  } catch (error) {
    console.log("⚠️ Send error, will retry...");
    state.isExtensionActive = false;
  }
}

// Smart message capture with rich text extraction
function smartCaptureMessage() {
  if (!state.isExtensionActive) {
    checkExtensionStatus();
    return;
  }

  checkForUrlChange();

  try {
    const assistantMessages = document.querySelectorAll(
      '[data-message-author-role="assistant"]'
    );

    if (assistantMessages.length > 0) {
      const lastMessageElement =
        assistantMessages[assistantMessages.length - 1];
      const { text: messageText, html: messageHtml } =
        extractRichMessageText(lastMessageElement);
      const messageId = generateMessageId(lastMessageElement);

      if (!messageText || messageText.length < 5) {
        // Reduced minimum length
        return;
      }

      const isNewMessage = messageId !== state.lastCapturedMessageId;
      const isSameMessageButUpdated =
        messageId === state.lastCapturedMessageId &&
        messageText !== state.lastCapturedMessage;

      console.log(`📊 Message Analysis:`, {
        id: messageId,
        isNew: isNewMessage,
        isUpdated: isSameMessageButUpdated,
        length: messageText.length,
        prevLength: state.lastMessageLength,
      });

      // Handle new message detection - CAPTURE IMMEDIATELY
      if (isNewMessage) {
        console.log("🆕 NEW MESSAGE DETECTED - Capturing immediately");
        state.lastCapturedMessageId = messageId;
        state.currentStreamingMessageId = messageId;
        state.lastMessageLength = messageText.length;
        state.isCurrentlyStreaming = true;

        // CAPTURE IMMEDIATELY without waiting
        state.lastCapturedMessage = messageText;

        safeSendToBackground(
          {
            action: "newChatMessage",
            content: messageText,
            htmlContent: messageHtml,
            role: "assistant",
            timestamp: new Date().toISOString(),
            url: window.location.href,
            messageId: messageId,
            isUpdate: false,
            shouldReplaceAllContent: true, // REPLACE immediately for new messages
          },
          false
        ); // false = treat as final immediately

        safeHighlightMessage(lastMessageElement);
        return;
      }

      // Handle streaming updates - CAPTURE EVERY CHANGE
      if (isSameMessageButUpdated && state.isCurrentlyStreaming) {
        console.log("📈 Message updated - Capturing immediately");
        state.lastCapturedMessage = messageText;
        state.lastMessageLength = messageText.length;

        // CAPTURE EVERY UPDATE in real-time
        safeSendToBackground(
          {
            action: "newChatMessage",
            content: messageText,
            htmlContent: messageHtml,
            role: "assistant",
            timestamp: new Date().toISOString(),
            url: window.location.href,
            messageId: messageId,
            isUpdate: true,
            shouldReplaceAllContent: true, // ALWAYS replace for real-time updates
          },
          false
        ); // false = treat every update as "final"
      }
    }
  } catch (error) {
    console.log("⚠️ Capture error, continuing...", error);
  }
}

// Extract rich text with formatting preserved
function extractRichMessageText(messageElement) {
  try {
    let contentElement =
      messageElement.querySelector('[data-message-author-role="assistant"]') ||
      messageElement;

    // Find the main markdown content
    const markdownElement =
      contentElement.querySelector('.markdown, [class*="markdown"]') ||
      contentElement;

    // Clone the element to work with
    const clone = markdownElement.cloneNode(true);

    // Remove unwanted UI elements but keep formatting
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
      ".flex.items-center", // Remove action bars
    ];

    unwantedSelectors.forEach((selector) => {
      try {
        clone.querySelectorAll(selector).forEach((el) => el.remove());
      } catch (e) {
        // Ignore selector errors
      }
    });

    // Get clean HTML with formatting preserved
    let cleanHtml = clone.innerHTML;

    // Clean up HTML but preserve formatting
    cleanHtml = cleanHtml
      .replace(/<div class="[^"]*flex[^"]*"[^>]*>.*?<\/div>/gs, "") // Remove flex containers
      .replace(/<div[^>]*>\s*<\/div>/g, "") // Remove empty divs
      .replace(/\s*class="[^"]*"/g, "") // Remove classes but keep tags
      .replace(/\s*style="[^"]*"/g, "") // Remove inline styles
      .replace(/\s*data-[^=]*="[^"]*"/g, "") // Remove data attributes
      .replace(/<span>(.*?)<\/span>/g, "$1") // Remove unnecessary spans
      .replace(/\n\s*\n\s*\n/g, "\n\n") // Clean up excessive newlines
      .trim();

    // Convert HTML to plain text while preserving structure
    const tempDiv = document.createElement("div");
    tempDiv.innerHTML = cleanHtml;

    // Get plain text version
    const plainText = tempDiv.textContent || tempDiv.innerText || "";

    // Clean up plain text
    const cleanText = plainText
      .replace(/\n\s*\n\s*\n/g, "\n\n")
      .replace(/[ \t]+/g, " ")
      .trim();

    // Remove common UI text artifacts from both HTML and text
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

    let finalText = cleanText;
    let finalHtml = cleanHtml;

    artifactsToRemove.forEach((artifact) => {
      finalText = finalText.replace(new RegExp(artifact, "gi"), "");
      finalHtml = finalHtml.replace(new RegExp(artifact, "gi"), "");
    });

    finalText = finalText.replace(/\s+/g, " ").trim();
    finalHtml = finalHtml.replace(/\s+/g, " ").trim();

    return {
      text: finalText,
      html: finalHtml,
    };
  } catch (error) {
    console.error("❌ Error extracting rich message text:", error);
    const fallbackText = messageElement.textContent || "";
    return {
      text: fallbackText,
      html: fallbackText,
    };
  }
}

// Improved completion detection
function isMessageComplete(text) {
  if (text.length < 10) return false; // Very low minimum

  // Don't wait for "completion" - capture everything in real-time
  // Just basic checks to avoid capturing empty messages
  const hasReasonableLength = text.length > 20;
  const hasContent = text.trim().length > 0;

  return hasContent && hasReasonableLength;
}
// function isMessageComplete(text) {
//   if (text.length < 50) return false; // Increased minimum length

//   // Check for proper ending punctuation
//   const hasProperEnding = /[.!?]\s*$/.test(text);

//   // Check if it doesn't end with incomplete patterns
//   const noTrailingIncomplete =
//     !/\.\.\.$|…$|\band\s*$|\bthe\s*$|\bto\s*$|\bfor\s*$/i.test(text);

//   // Check for ChatGPT's typical completion phrases
//   const hasCompletionPhrase =
//     /(does that answer|let me know|hope that helps|any other questions|feel free to|best of luck|anything else\?)/i.test(
//       text
//     );

//   // Check if last sentence is reasonable length
//   const sentences = text.split(/[.!?]/);
//   const lastSentence = sentences[sentences.length - 1]?.trim() || "";
//   const lastSentenceReasonable =
//     lastSentence.length > 10 && lastSentence.length < 150;

//   return (
//     (hasProperEnding && noTrailingIncomplete) ||
//     hasCompletionPhrase ||
//     lastSentenceReasonable
//   );
// }

// Generate a stable ID for each message
function generateMessageId(messageElement) {
  try {
    // Use the message's position in the conversation for stable ID
    const allMessages = document.querySelectorAll(
      '[data-message-author-role="assistant"]'
    );
    const index = Array.from(allMessages).indexOf(messageElement);
    return `assistant-message-${index}`;
  } catch (error) {
    return `message-${Date.now()}`;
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

    mutations.forEach((mutation) => {
      if (mutation.type === "childList" || mutation.type === "characterData") {
        shouldCheck = true;
      }
    });

    if (shouldCheck) {
      // IMMEDIATE capture - no delay
      if (state.streamingTimeout) {
        clearTimeout(state.streamingTimeout);
      }
      state.streamingTimeout = setTimeout(smartCaptureMessage, 100); // Reduced to 100ms
    }
  });

  try {
    const mainContainer = document.querySelector("main") || document.body;
    state.observer.observe(mainContainer, {
      childList: true,
      subtree: true,
      characterData: true,
      characterDataOldValue: true, // Track text changes
    });
    console.log("👀 REAL-TIME observer active - immediate capture");
  } catch (error) {
    console.log("⚠️ Observer setup failed, using fallback...", error);
    state.checkInterval = setInterval(smartCaptureMessage, 500); // Increased frequency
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
  console.log(
    "📝 Will replace ALL previous content in Docs with latest message"
  );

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
  const assistantMessages = document.querySelectorAll(
    '[data-message-author-role="assistant"]'
  );
  console.log(`Found ${assistantMessages.length} assistant messages:`);
  assistantMessages.forEach((msg, index) => {
    const { text, html } = extractRichMessageText(msg);
    console.log(
      `${index + 1}. Length: ${
        text.length
      } chars, Complete: ${isMessageComplete(text)}`
    );
    console.log(`   Preview: ${text.substring(0, 100)}...`);
    console.log(`   HTML Preview: ${html.substring(0, 100)}...`);
  });
  smartCaptureMessage();
};

console.log(
  "✅ SMART ChatGPT monitoring active - will replace ALL Docs content with latest message"
);
console.log("💡 Use chatGPTRecovery() if capture stops");
console.log("💡 Use chatGPTTest() to check messages");
