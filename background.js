console.log("🟢 Background script loading...");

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
    try {
      console.log("📤 Saving to Google Docs:", {
        contentLength: messageData.content?.length,
        isUpdate: messageData.isUpdate,
      });

      const token = await this.getAuthToken();
      if (!token) {
        throw new Error("Authentication required");
      }

      // If this is an update, delete the last entry first
      if (
        messageData.isUpdate &&
        messageData.messageId === this.lastMessageId
      ) {
        await this.deleteLastEntry(token);
      }

      // Format and insert the new/updated message
      const timestamp = new Date(messageData.timestamp).toLocaleString();
      const roleDisplay = messageData.role === "user" ? "You" : "ChatGPT";
      const formattedContent = `[${timestamp}] ${roleDisplay}: ${messageData.content}\n\n`;

      const response = await fetch(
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
                insertText: {
                  location: { index: 1 },
                  text: formattedContent,
                },
              },
            ],
          }),
        }
      );

      if (!response.ok) {
        if (response.status === 401) {
          await this.refreshAuthToken();
          return this.saveToGoogleDocs(messageData);
        }
        throw new Error(`Google Docs API error: ${response.status}`);
      }

      // Store the message ID for future updates
      this.lastMessageId = messageData.messageId;

      console.log("✅ Successfully saved to Google Docs");
      if (messageData.isUpdate) {
        this.showNotification("Message updated in Google Docs!", "success");
      } else {
        this.showNotification("Message saved to Google Docs!", "success");
      }
    } catch (error) {
      console.error("❌ Error saving to Google Docs:", error);
      this.showNotification(
        "Failed to save to Google Docs: " + error.message,
        "error"
      );

      // Requeue with delay
      setTimeout(() => {
        this.messageQueue.unshift(messageData);
      }, 10000);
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
