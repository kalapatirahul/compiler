const admin = require("firebase-admin");

let db = null;

try {
    const credentials = process.env.FIREBASE_SERVICE_ACCOUNT;

    if (credentials) {
        const serviceAccount = JSON.parse(credentials);

        if (!admin.apps.length) {
            admin.initializeApp({
                credential: admin.credential.cert(serviceAccount)
            });
        }

        db = admin.firestore();

        console.log("Firebase initialized successfully.");
    } else {
        console.warn("Firebase credentials are not configured.");
    }

} catch (error) {
    console.error("Firebase initialization failed:", error.message);
}

module.exports = db;