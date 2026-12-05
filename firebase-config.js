const {
    initializeApp,
    getApps,
    getApp,
    cert
} = require("firebase-admin/app");

const {
    getFirestore
} = require("firebase-admin/firestore");

let db = null;

try {

    const credentials =
        process.env.FIREBASE_SERVICE_ACCOUNT;

    if (credentials) {

        const serviceAccount =
            JSON.parse(credentials);

        const firebaseApp = getApps().length === 0
            ? initializeApp({
                credential: cert(serviceAccount)
            })
            : getApp();

        db = getFirestore(firebaseApp);

        console.log("Firebase initialized successfully.");

    } else {

        console.warn("Firebase credentials are not configured.");

    }

} catch (error) {

    console.error(
        "Firebase initialization failed:",
        error.message
    );

}

module.exports = db;
