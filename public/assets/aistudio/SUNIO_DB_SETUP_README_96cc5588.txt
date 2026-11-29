SUNIO DATABASE SETUP
====================

FILES
-----
1. SUNIO_DB_PATHS.env
2. sunio_intent_knowledge_v2.db

ENVIRONMENT VALUES
------------------
SUNIO_DB_PATH=./data/sunio.db
SUNIO_KNOWLEDGE_DB_PATH=./data/sunio_intent_knowledge_v2.db

SETUP
-----
1. Create a folder named `data` in the Sunio project root.
2. Copy `sunio_intent_knowledge_v2.db` into that folder.
3. Copy the two SUNIO_* path values from SUNIO_DB_PATHS.env into the project's .env file.
4. The application should create `./data/sunio.db` on first startup. This is the live user-data database. Do not replace it with the knowledge database.
5. Keep the two databases separate:
   - sunio.db: real user expenses, reminders, grocery entries, lending records, thoughts and other app data.
   - sunio_intent_knowledge_v2.db: read-only/reference knowledge for language, intent classification, aliases, examples and segmentation.
6. Ensure the application has read access to the knowledge DB and read/write access to the data directory.
7. In Docker, mount/persist the data directory so real user records survive container rebuilds.

PUSH NOTIFICATIONS
------------------
The VAPID values in SUNIO_DB_PATHS.env are placeholders only. Generate a real VAPID public/private key pair and replace them before enabling Web Push. Never commit the private key to GitHub or expose it in frontend code.

IMPORTANT
---------
Do not delete or overwrite an existing sunio.db during rebranding or setup. Back up the existing user database before any migration.
