class GoogleDocsService {
    constructor() {
        this.docId = null;
        this.isAuthenticated = false;
        this.authToken = null;
    }

    async initialize(docId) {
        this.docId = docId;
        await this.authenticate();
        return this.isAuthenticated;
    }

    async authenticate() {
        return new Promise((resolve) => {
            chrome.identity.getAuthToken({ interactive: true }, (token) => {
                if (chrome.runtime.lastError) {
                    console.error('Authentication failed:', chrome.runtime.lastError);
                    this.isAuthenticated = false;
                    this.authToken = null;
                    resolve(false);
                } else {
                    console.log('Successfully authenticated with Google');
                    this.isAuthenticated = true;
                    this.authToken = token;
                    resolve(true);
                }
            });
        });
    }

    async getDocumentInfo() {
        if (!this.isAuthenticated) {
            await this.authenticate();
        }

        try {
            const response = await fetch(`https://docs.googleapis.com/v1/documents/${this.docId}`, {
                method: 'GET',
                headers: {
                    'Authorization': `Bearer ${this.authToken}`,
                    'Content-Type': 'application/json'
                }
            });

            if (!response.ok) {
                throw new Error(`Failed to get document info: ${response.status}`);
            }

            const document = await response.json();
            return {
                title: document.title,
                length: document.body.content ? document.body.content.length : 0
            };
        } catch (error) {
            console.error('Error getting document info:', error);
            throw error;
        }
    }

    async appendText(content, timestamp = null) {
        if (!this.isAuthenticated) {
            const authenticated = await this.authenticate();
            if (!authenticated) {
                throw new Error('Not authenticated with Google');
            }
        }

        const formattedContent = timestamp ? 
            `[${new Date(timestamp).toLocaleString()}] ${content}\n\n` : 
            `${content}\n\n`;

        try {
            // First, get the current document to find the end index
            const documentInfo = await this.getDocumentInfo();
            const endIndex = await this.calculateEndIndex();

            const requests = [{
                insertText: {
                    location: {
                        index: endIndex
                    },
                    text: formattedContent
                }
            }];

            const response = await fetch(`https://docs.googleapis.com/v1/documents/${this.docId}:batchUpdate`, {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${this.authToken}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    requests: requests
                })
            });

            if (!response.ok) {
                // If token expired, refresh and retry
                if (response.status === 401) {
                    await this.refreshToken();
                    return this.appendText(content, timestamp);
                }
                throw new Error(`Google Docs API error: ${response.status} - ${await response.text()}`);
            }

            console.log('Successfully appended text to Google Docs');
            return true;
        } catch (error) {
            console.error('Error appending to Google Docs:', error);
            throw error;
        }
    }

    async calculateEndIndex() {
        try {
            const response = await fetch(`https://docs.googleapis.com/v1/documents/${this.docId}`, {
                method: 'GET',
                headers: {
                    'Authorization': `Bearer ${this.authToken}`,
                    'Content-Type': 'application/json'
                }
            });

            if (!response.ok) {
                throw new Error(`Failed to get document: ${response.status}`);
            }

            const document = await response.json();
            
            // Find the last index in the document
            if (document.body && document.body.content && document.body.content.length > 0) {
                const lastElement = document.body.content[document.body.content.length - 1];
                if (lastElement.paragraph && lastElement.paragraph.elements) {
                    const lastParagraph = lastElement.paragraph.elements[lastElement.paragraph.elements.length - 1];
                    if (lastParagraph.textRun) {
                        return lastElement.endIndex;
                    }
                }
                return lastElement.endIndex;
            }
            
            // If document is empty, start at index 1 (after the document start)
            return 1;
        } catch (error) {
            console.error('Error calculating end index:', error);
            // Fallback to a safe index
            return 1;
        }
    }

    async refreshToken() {
        return new Promise((resolve) => {
            chrome.identity.removeCachedAuthToken({ token: this.authToken }, () => {
                chrome.identity.getAuthToken({ interactive: false }, (newToken) => {
                    if (chrome.runtime.lastError) {
                        console.error('Token refresh failed:', chrome.runtime.lastError);
                        this.isAuthenticated = false;
                        this.authToken = null;
                        resolve(false);
                    } else {
                        this.authToken = newToken;
                        this.isAuthenticated = true;
                        console.log('Token refreshed successfully');
                        resolve(true);
                    }
                });
            });
        });
    }

    async validateDocumentAccess() {
        if (!this.docId) {
            return { valid: false, error: 'No document ID specified' };
        }

        try {
            const documentInfo = await this.getDocumentInfo();
            return { 
                valid: true, 
                title: documentInfo.title,
                length: documentInfo.length
            };
        } catch (error) {
            return { 
                valid: false, 
                error: error.message 
            };
        }
    }

    logout() {
        if (this.authToken) {
            chrome.identity.removeCachedAuthToken({ token: this.authToken }, () => {
                console.log('Logged out from Google');
            });
        }
        this.isAuthenticated = false;
        this.authToken = null;
    }
}

// Create singleton instance
const googleDocsService = new GoogleDocsService();