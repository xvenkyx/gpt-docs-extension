console.log("🟢 Background script loading...");

function cleanHTMLForDocs(html) {
  return (
    html
      // Preserve paragraphs with proper spacing
      .replace(/<p>/gi, "\n")
      .replace(/<\/p>/gi, "\n")

      // Preserve line breaks
      .replace(/<br\s*\/?>/gi, "\n")

      // Preserve divs as newlines
      .replace(/<div>/gi, "\n")
      .replace(/<\/div>/gi, "\n")

      // Preserve bold formatting
      .replace(/<strong>(.*?)<\/strong>/gi, "*$1*")
      .replace(/<b>(.*?)<\/b>/gi, "*$1*")

      // Preserve italic formatting
      .replace(/<em>(.*?)<\/em>/gi, "_$1_")
      .replace(/<i>(.*?)<\/i>/gi, "_$1_")

      // Preserve code formatting
      .replace(/<code>(.*?)<\/code>/gi, "`$1`")
      .replace(/<pre>(.*?)<\/pre>/gi, "\n```\n$1\n```\n")

      // Handle lists properly
      .replace(/<ul>/gi, "\n")
      .replace(/<\/ul>/gi, "\n")
      .replace(/<ol>/gi, "\n")
      .replace(/<\/ol>/gi, "\n")
      .replace(/<li>/gi, "• ")
      .replace(/<\/li>/gi, "\n")

      // Remove all other HTML tags
      .replace(/<[^>]*>/g, "")

      // Clean up whitespace
      .replace(/\n\s+/g, "\n") // Remove spaces after newlines
      .replace(/\s+\n/g, "\n") // Remove spaces before newlines
      .replace(/\n\s*\n\s*\n/g, "\n\n") // Max 2 consecutive newlines
      .replace(/^\s+|\s+$/g, "") // Trim
      .replace(/\n{3,}/g, "\n\n")
  ); // Replace 3+ newlines with 2
}

class BackgroundManager {
  constructor() {
    this.messageQueue = [];
    this.isProcessing = false;
    this.googleDocsEnabled = false;
    this.docId = null;
    this.lastMessageId = null;

    console.log("🔧 Background manager initializing...");
    this.init();
  }

  init() {
    this.loadSettings();
    this.setupMessageListeners();
    this.startQueueProcessor();
    console.log("✅ Background manager fully initialized");
  }

  loadSettings() {
    chrome.storage.local.get(["googleDocsEnabled", "docId"], (result) => {
      this.googleDocsEnabled = result.googleDocsEnabled || false;
      this.docId = result.docId || null;
      console.log("📋 Loaded settings:", {
        googleDocsEnabled: this.googleDocsEnabled,
        docId: this.docId ? "***" + this.docId.slice(-8) : "null",
      });
    });
  }

  setupMessageListeners() {
    console.log("📡 Setting up message listeners...");

    chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
      console.log("📨 Received message:", request.action);

      if (request.action === "newChatMessage") {
        this.handleNewMessage(request);
        sendResponse({ success: true, received: true });
      }

      if (request.action === "updateSettings") {
        this.handleSettingsUpdate(request);
        sendResponse({ success: true, updated: true });
      }

      if (request.action === "testConnection") {
        sendResponse({
          success: true,
          connected: true,
          message: "Background script is running",
        });
      }

      if (request.action === "testGoogleDocs") {
        this.testGoogleDocsConnection(request.docId).then((result) => {
          sendResponse(result);
        });
        return true;
      }

      return true;
    });

    console.log("✅ Message listeners setup complete");
  }

  async testGoogleDocsConnection(docId) {
    try {
      const token = await this.getAuthToken();
      if (!token) {
        return {
          success: false,
          error: "Authentication failed. Please grant permissions.",
        };
      }

      const response = await fetch(
        `https://docs.googleapis.com/v1/documents/${docId}`,
        {
          method: "GET",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
        }
      );

      if (!response.ok) {
        if (response.status === 404) {
          return {
            success: false,
            error: "Document not found. Check your Document ID.",
          };
        } else if (response.status === 403) {
          return {
            success: false,
            error: "No permission to access this document.",
          };
        } else {
          return { success: false, error: `API error: ${response.status}` };
        }
      }

      const document = await response.json();
      return {
        success: true,
        documentTitle: document.title,
        documentLength: document.body.content?.length || 0,
      };
    } catch (error) {
      console.error("❌ Google Docs test failed:", error);
      return { success: false, error: error.message };
    }
  }

  handleNewMessage(messageData) {
    const isUpdate = messageData.isUpdate || false;
    const isStreamingUpdate = messageData.isStreamingUpdate || false;
    const isFinal = messageData.isFinal || false;
    const messageId = messageData.messageId;

    console.log("📝 MESSAGE DETAILS:", {
      role: messageData.role,
      length: messageData.content?.length,
      isUpdate: isUpdate,
      isStreamingUpdate: isStreamingUpdate,
      isFinal: isFinal,
      messageId: messageId,
      preview: messageData.content?.substring(0, 100),
    });

    // CRITICAL: If this is a streaming update, replace the previous version
    if (isStreamingUpdate && messageData.messageId === this.lastMessageId) {
      console.log("🔄 Streaming update - will replace previous version");
      // This will trigger the deleteLastEntry logic in saveToGoogleDocs
    }

    // Show notification for final complete messages only
    if (
      !messageData.isTest &&
      messageData.role &&
      messageData.content &&
      isFinal &&
      !isUpdate
    ) {
      this.showMessageNotification(messageData);
    }

    // Add metadata for processing
    messageData.isUpdate = isUpdate || isStreamingUpdate; // Treat streaming updates as updates
    messageData.messageId = messageId;
    messageData.isFinal = isFinal;

    // Add to queue
    this.messageQueue.push(messageData);
    this.processQueue();
  }

  handleSettingsUpdate(settings) {
    console.log("⚙️ Settings update received");
    this.googleDocsEnabled = settings.googleDocsEnabled;
    this.docId = settings.docId;

    chrome.storage.local.set({
      googleDocsEnabled: this.googleDocsEnabled,
      docId: this.docId,
    });
  }

  startQueueProcessor() {
    setInterval(() => {
      this.processQueue();
    }, 5000);
  }

  async processQueue() {
    if (this.isProcessing || this.messageQueue.length === 0) {
      return;
    }

    this.isProcessing = true;

    try {
      while (this.messageQueue.length > 0) {
        const message = this.messageQueue.shift();

        if (this.googleDocsEnabled && this.docId) {
          await this.saveToGoogleDocs(message);
        }

        await this.saveToLocalStorage(message);
      }
    } catch (error) {
      console.error("❌ Error processing queue:", error);
    } finally {
      this.isProcessing = false;
    }
  }

  async saveToGoogleDocs(messageData) {
    // Add rapid update protection
    const now = Date.now();
    if (this.lastSaveTime && now - this.lastSaveTime < 500) {
      // 500ms cooldown
      console.log("⚡ Too rapid update, skipping...");
      return;
    }
    this.lastSaveTime = now;
    try {
      console.log("📤 Saving to Google Docs:", {
        contentLength: messageData.content?.length,
        shouldReplaceAllContent: messageData.shouldReplaceAllContent,
        isFinal: messageData.isFinal,
      });

      const token = await this.getAuthToken();
      if (!token) {
        throw new Error("Authentication required");
      }

      // CRITICAL: Only clear document for FINAL complete messages
      if (messageData.shouldReplaceAllContent && messageData.isFinal) {
        await this.clearEntireDocument(token);
      }

      const timestamp = new Date(messageData.timestamp).toLocaleString();
      const roleDisplay = "ChatGPT";

      // Use plain text content for Google Docs (they handle formatting better)
      const contentToInsert =
        messageData.content ||
        (messageData.htmlContent
          ? this.extractPlainText(messageData.htmlContent)
          : "");

      const headerText = `[${timestamp}] ${roleDisplay}:\n\n`;
      const fullText =
        headerText +
        contentToInsert +
        (messageData.isFinal ? "\n\n---\n\n" : "\n\n");

      const requests = [
        {
          insertText: {
            location: { index: 1 },
            text: fullText,
          },
        },
      ];

      // If we have HTML content, try to apply basic formatting
      if (messageData.htmlContent && messageData.isFinal) {
        this.addFormattingRequests(
          requests,
          headerText.length,
          contentToInsert,
          messageData.htmlContent
        );
      }

      const response = await fetch(
        `https://docs.googleapis.com/v1/documents/${this.docId}:batchUpdate`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ requests }),
        }
      );

      if (!response.ok) {
        if (response.status === 401) {
          await this.refreshAuthToken();
          return this.saveToGoogleDocs(messageData);
        }
        throw new Error(`Google Docs API error: ${response.status}`);
      }

      console.log("✅ Successfully saved to Google Docs");
    } catch (error) {
      console.error("❌ Error saving to Google Docs:", error);
      setTimeout(() => {
        this.messageQueue.unshift(messageData);
      }, 10000);
    }
  }

  // Add these helper methods to the BackgroundManager class:
  extractPlainText(html) {
    // Simple HTML to plain text converter
    return html
      .replace(/<p>/gi, "\n")
      .replace(/<\/p>/gi, "\n")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<li>/gi, "\n• ")
      .replace(/<\/li>/gi, "")
      .replace(/<strong>(.*?)<\/strong>/gi, "$1") // Remove strong tags for now
      .replace(/<b>(.*?)<\/b>/gi, "$1")
      .replace(/<em>(.*?)<\/em>/gi, "$1")
      .replace(/<i>(.*?)<\/i>/gi, "$1")
      .replace(/<code>(.*?)<\/code>/gi, "$1")
      .replace(/<[^>]*>/g, "")
      .replace(/\n\s*\n/g, "\n\n")
      .trim();
  }

  addFormattingRequests(requests, headerLength, content, html) {
    // Simple bold formatting detection
    const boldRegex = /<strong>(.*?)<\/strong>|<b>(.*?)<\/b>/gi;
    let match;

    while ((match = boldRegex.exec(html)) !== null) {
      const boldText = match[1] || match[2];
      const startIndex = content.indexOf(boldText);

      if (startIndex !== -1) {
        requests.push({
          updateTextStyle: {
            range: {
              startIndex: headerLength + startIndex + 1,
              endIndex: headerLength + startIndex + boldText.length + 1,
            },
            textStyle: {
              bold: true,
            },
            fields: "bold",
          },
        });
      }
    }
  }

  // NEW: Clear entire document content
  async clearEntireDocument(token) {
    try {
      console.log("🗑️ Clearing entire document content...");

      // Get document structure first
      const getResponse = await fetch(
        `https://docs.googleapis.com/v1/documents/${this.docId}`,
        {
          method: "GET",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
        }
      );

      if (!getResponse.ok) {
        throw new Error("Failed to get document for clearing");
      }

      const doc = await getResponse.json();

      // Find the end index of the document body (excluding header)
      let endIndex = 1; // Start after document header

      if (doc.body && doc.body.content && doc.body.content.length > 0) {
        const lastElement = doc.body.content[doc.body.content.length - 1];
        endIndex = lastElement.endIndex;
      }

      // Only clear if there's actual content
      if (endIndex > 1) {
        const clearResponse = await fetch(
          `https://docs.googleapis.com/v1/documents/${this.docId}:batchUpdate`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${token}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              requests: [
                {
                  deleteContentRange: {
                    range: {
                      startIndex: 1,
                      endIndex: endIndex,
                    },
                  },
                },
              ],
            }),
          }
        );

        if (clearResponse.ok) {
          console.log("✅ Entire document cleared successfully");
        } else {
          console.error(
            "⚠️ Could not clear document:",
            await clearResponse.text()
          );
        }
      }
    } catch (error) {
      console.error("⚠️ Error clearing document:", error);
      // Non-critical error, continue anyway
    }
  }

  async deleteLastEntry(token) {
    try {
      console.log("🗑️ Deleting previous incomplete message...");

      // Get document to find the last entry
      const getResponse = await fetch(
        `https://docs.googleapis.com/v1/documents/${this.docId}`,
        {
          method: "GET",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
        }
      );

      if (!getResponse.ok) {
        throw new Error("Failed to get document");
      }

      const doc = await getResponse.json();

      // Find the first content block (most recent entry at index 1)
      // We need to delete from index 1 to the end of the first paragraph
      if (doc.body.content && doc.body.content.length > 1) {
        const firstContentBlock = doc.body.content[1];
        const endIndex = firstContentBlock.endIndex;

        // Delete the content
        const deleteResponse = await fetch(
          `https://docs.googleapis.com/v1/documents/${this.docId}:batchUpdate`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${token}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              requests: [
                {
                  deleteContentRange: {
                    range: {
                      startIndex: 1,
                      endIndex: endIndex,
                    },
                  },
                },
              ],
            }),
          }
        );

        if (deleteResponse.ok) {
          console.log("✅ Previous message deleted");
        }
      }
    } catch (error) {
      console.error("⚠️ Could not delete previous entry:", error);
      // Non-critical error, continue anyway
    }
  }

  getAuthToken() {
    return new Promise((resolve) => {
      chrome.identity.getAuthToken({ interactive: true }, (token) => {
        if (chrome.runtime.lastError) {
          console.error("❌ Auth error:", chrome.runtime.lastError);
          resolve(null);
        } else {
          resolve(token);
        }
      });
    });
  }

  refreshAuthToken() {
    return new Promise((resolve) => {
      chrome.identity.getAuthToken({ interactive: false }, (token) => {
        if (token) {
          chrome.identity.removeCachedAuthToken({ token: token }, () => {
            resolve(true);
          });
        } else {
          resolve(false);
        }
      });
    });
  }

  async saveToLocalStorage(messageData) {
    try {
      const result = await chrome.storage.local.get(["capturedMessages"]);
      let existingMessages = result.capturedMessages || [];

      // If this is an update, remove the previous version
      if (messageData.isUpdate && messageData.messageId) {
        existingMessages = existingMessages.filter(
          (msg) => msg.messageId !== messageData.messageId
        );
      }

      const messageWithMeta = {
        content: messageData.content,
        role: messageData.role || "unknown",
        timestamp: messageData.timestamp,
        url: messageData.url,
        messageId: messageData.messageId,
        isUpdate: messageData.isUpdate || false,
        storageTime: new Date().toISOString(),
      };

      existingMessages.push(messageWithMeta);

      // Keep last 100 messages
      const trimmedMessages = existingMessages.slice(-100);

      await chrome.storage.local.set({ capturedMessages: trimmedMessages });

      console.log("💾 Saved to local storage. Total:", trimmedMessages.length);
      this.updateBadgeCount(trimmedMessages.length);
    } catch (error) {
      console.error("❌ Error saving to local storage:", error);
    }
  }

  updateBadgeCount(count) {
    if (chrome.action && chrome.action.setBadgeText) {
      try {
        const displayCount = count > 99 ? "99+" : count.toString();
        chrome.action.setBadgeText({ text: displayCount });
        chrome.action.setBadgeBackgroundColor({ color: "#10a37f" });
      } catch (error) {
        console.log("ℹ️ Badge update not supported");
      }
    }
  }

  showMessageNotification(messageData) {
    if (chrome.notifications) {
      try {
        const roleDisplay = messageData.role === "user" ? "You" : "ChatGPT";
        const truncatedContent =
          messageData.content.length > 80
            ? messageData.content.substring(0, 80) + "..."
            : messageData.content;

        chrome.notifications.create({
          type: "basic",
          iconUrl:
            "data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iNDgiIGhlaWdodD0iNDgiIHZpZXdCb3g9IjAgMCA0OCA0OCIgZmlsbD0ibm9uZSIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj4KPHJlY3Qgd2lkdGg9IjQ4IiBoZWlnaHQ9IjQ4IiBmaWxsPSIjMTBhMzdmIi8+Cjx0ZXh0IHg9IjI0IiB5PSIzMCIgZmlsbD0id2hpdGUiIGZvbnQtZmFtaWx5PSJBcmlhbCIgZm9udC1zaXplPSIyMCIgdGV4dC1hbmNob3I9Im1pZGRsZSI+QzwvdGV4dD4KPC9zdmc+Cg==",
          title: `ChatGPT Message Captured`,
          message: `${roleDisplay}: ${truncatedContent}`,
          priority: 1,
          requireInteraction: false,
        });
      } catch (error) {
        console.log("ℹ️ Notifications not available");
      }
    }
  }

  showNotification(message, type = "info") {
    if (chrome.notifications) {
      chrome.notifications.create({
        type: "basic",
        iconUrl:
          "data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iNDgiIGhlaWdodD0iNDgiIHZpZXdCb3g9IjAgMCA0OCA0OCIgZmlsbD0ibm9uZSIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj4KPHJlY3Qgd2lkdGg9IjQ4IiBoZWlnaHQ9IjQ4IiBmaWxsPSIjMTBhMzdmIi8+Cjx0ZXh0IHg9IjI0IiB5PSIzMCIgZmlsbD0id2hpdGUiIGZvbnQtZmFtaWx5PSJBcmlhbCIgZm9udC1zaXplPSIyMCIgdGV4dC1hbmNob3I9Im1pZGRsZSI+QzwvdGV4dD4KPC9zdmc+Cg==",
        title: "ChatGPT Capture",
        message: message,
        priority: type === "error" ? 2 : 1,
      });
    }
  }
}

const backgroundManager = new BackgroundManager();

let keepAliveInterval = setInterval(() => {
  console.log("❤️ Heartbeat -", new Date().toLocaleTimeString());
}, 30000);

chrome.runtime.onSuspend.addListener(() => {
  clearInterval(keepAliveInterval);
});

chrome.runtime.onInstalled.addListener((details) => {
  console.log("🎉 Extension installed/updated:", details.reason);
  chrome.storage.local.get(["capturedMessages"], (result) => {
    if (!result.capturedMessages) {
      chrome.storage.local.set({ capturedMessages: [] });
    }
  });
});

console.log("✅ Background script ready with smart update support");
