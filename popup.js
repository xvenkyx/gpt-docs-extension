class PopupManager {
    constructor() {
        this.settings = {
            googleDocsEnabled: false,
            docId: ''
        };
        this.init();
    }

    async init() {
        await this.loadSettings();
        this.setupEventListeners();
        this.updateUI();
        this.loadStats();
    }

    async loadSettings() {
        try {
            const result = await chrome.storage.local.get(['googleDocsEnabled', 'docId', 'capturedMessages']);
            
            this.settings.googleDocsEnabled = result.googleDocsEnabled || false;
            this.settings.docId = result.docId || '';
            
            console.log('Loaded settings:', this.settings);
        } catch (error) {
            console.error('Error loading settings:', error);
        }
    }

    setupEventListeners() {
        // Save button
        document.getElementById('saveBtn').addEventListener('click', () => {
            this.saveSettings();
        });

        // Enter key in docId field
        document.getElementById('docId').addEventListener('keypress', (e) => {
            if (e.key === 'Enter') {
                this.saveSettings();
            }
        });

        // Toggle change
        document.getElementById('docsToggle').addEventListener('change', (e) => {
            if (e.target.checked) {
                document.getElementById('docId').focus();
            }
        });

        // View Messages button
        document.getElementById('viewMessages').addEventListener('click', () => {
            this.showCapturedMessages();
        });

        // Clear Messages button
        document.getElementById('clearMessages').addEventListener('click', () => {
            this.clearCapturedMessages();
        });
    }

    updateUI() {
        document.getElementById('docsToggle').checked = this.settings.googleDocsEnabled;
        document.getElementById('docId').value = this.settings.docId;
        
        this.updateStatus();
    }

    updateStatus() {
        const statusElement = document.getElementById('status');
        if (this.settings.googleDocsEnabled && this.settings.docId) {
            statusElement.textContent = '✅ Google Docs Integration Enabled';
            statusElement.className = 'status connected';
        } else {
            statusElement.textContent = '⚠️ Enable Google Docs Integration';
            statusElement.className = 'status disconnected';
        }
    }

    async saveSettings() {
        try {
            const docsToggle = document.getElementById('docsToggle').checked;
            const docId = document.getElementById('docId').value.trim();
            
            // Validate Google Docs connection if enabling
            if (docsToggle) {
                if (!docId) {
                    this.showStatus('Please enter a Document ID', 'error');
                    return;
                }
                
                const isValid = await this.validateGoogleDocsConnection();
                if (!isValid) {
                    return;
                }
            }
            
            this.settings.googleDocsEnabled = docsToggle;
            this.settings.docId = docId;

            // Save to storage
            await chrome.storage.local.set({
                googleDocsEnabled: docsToggle,
                docId: docId
            });

            // Send to background script
            await chrome.runtime.sendMessage({
                action: 'updateSettings',
                googleDocsEnabled: docsToggle,
                docId: docId
            });

            this.updateUI();
            this.showMessage('Settings saved successfully!', 'success');
            
        } catch (error) {
            console.error('Error saving settings:', error);
            this.showMessage('Error saving settings', 'error');
        }
    }

    async validateGoogleDocsConnection() {
        try {
            const docId = document.getElementById('docId').value.trim();
            
            if (!docId) {
                this.showStatus('Please enter a Document ID', 'error');
                return false;
            }

            this.showStatus('Testing Google Docs connection...', 'loading');

            // Test authentication and document access
            const response = await chrome.runtime.sendMessage({
                action: 'testGoogleDocs',
                docId: docId
            });

            if (response.success) {
                this.showStatus(`✅ Connected to: ${response.documentTitle}`, 'success');
                return true;
            } else {
                this.showStatus(`❌ ${response.error}`, 'error');
                return false;
            }
        } catch (error) {
            console.error('Validation error:', error);
            this.showStatus('Connection test failed', 'error');
            return false;
        }
    }

    showStatus(message, type) {
        const statusElement = document.getElementById('status');
        statusElement.textContent = message;
        statusElement.className = `status ${type}`;
    }

    async loadStats() {
        try {
            const result = await chrome.storage.local.get(['capturedMessages']);
            const messages = result.capturedMessages || [];
            
            document.getElementById('messageCount').textContent = messages.length;
            
            if (messages.length > 0) {
                const lastMessage = messages[messages.length - 1];
                const lastDate = new Date(lastMessage.timestamp);
                document.getElementById('lastCapture').textContent = lastDate.toLocaleString();
                
                // Show recent message preview
                const preview = lastMessage.content.substring(0, 80) + (lastMessage.content.length > 80 ? '...' : '');
                document.getElementById('lastMessagePreview').textContent = `Last: ${preview}`;
                document.getElementById('lastMessagePreview').style.display = 'block';
            } else {
                document.getElementById('lastCapture').textContent = 'Never';
                document.getElementById('lastMessagePreview').style.display = 'none';
            }
        } catch (error) {
            console.error('Error loading stats:', error);
        }
    }

    async showCapturedMessages() {
        try {
            const result = await chrome.storage.local.get(['capturedMessages']);
            const messages = result.capturedMessages || [];
            
            if (messages.length === 0) {
                alert('No messages captured yet.');
                return;
            }
            
            // Create a formatted list of messages
            const messageList = messages.slice(-10).map((msg, index) => {
                const date = new Date(msg.timestamp).toLocaleString();
                const role = msg.role === 'user' ? 'You' : 'ChatGPT';
                const content = msg.content.length > 100 ? msg.content.substring(0, 100) + '...' : msg.content;
                return `${messages.length - 10 + index + 1}. [${date}] ${role}: ${content}`;
            }).join('\n\n');
            
            alert(`Last 10 Captured Messages:\n\n${messageList}`);
            
        } catch (error) {
            console.error('Error showing messages:', error);
            alert('Error loading captured messages.');
        }
    }

    async clearCapturedMessages() {
        try {
            if (confirm('Are you sure you want to clear all captured messages? This cannot be undone.')) {
                await chrome.storage.local.set({ capturedMessages: [] });
                await this.loadStats();
                this.showMessage('Messages cleared!', 'success');
                console.log('All captured messages cleared');
            }
        } catch (error) {
            console.error('Error clearing messages:', error);
            this.showMessage('Error clearing messages', 'error');
        }
    }

    showMessage(text, type) {
        const button = document.getElementById('saveBtn');
        const originalText = button.textContent;
        
        button.textContent = text;
        button.style.background = type === 'success' ? '#28a745' : 
                                type === 'error' ? '#dc3545' : '#007bff';
        
        setTimeout(() => {
            button.textContent = originalText;
            button.style.background = '';
        }, 2000);
    }
}

// Initialize when popup loads
document.addEventListener('DOMContentLoaded', () => {
    new PopupManager();
});