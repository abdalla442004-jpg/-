"""The database file: made once, and brought up to date without losing anything."""

import sqlite3
import unittest
from unittest import mock

from tests.base import DashboardTest
from terra_dashboard import db, profit


class UpgradeTest(DashboardTest):
    def first_version(self):
        """The file as the first version of the dashboard left it, with an order and three ad accounts."""
        with mock.patch.object(db, "VERSIONS", db.VERSIONS[:1]):
            self.order("1", "2026-11-03", 50, [(7, 1, 50)])
            with db.writing() as connection:
                connection.executemany(
                    "INSERT INTO ad_accounts (platform, id, name, currency, status, enabled) VALUES (?, ?, ?, 'EGP', ?, ?)", [
                        ("tiktok", "71", "شغّال", "STATUS_ENABLE", 1), ("tiktok", "72", "مش معلّم", "STATUS_ENABLE", 0),
                        ("tiktok", "73", "من ملف", "", 1)])
            db.set_setting("merchant_account", {"id": "555", "name": "متجري"})
            db.set_setting("sync_minutes", 60)
            self.assertEqual(db.value("PRAGMA user_version"), 1)
            db.close()

    def test_an_older_file_keeps_its_numbers_and_its_links(self):
        self.first_version()
        self.assertEqual(db.value("PRAGMA user_version"), len(db.VERSIONS))
        self.assertEqual(db.value("SELECT total FROM orders"), 50)
        self.assertEqual({row["id"]: row["access"] for row in db.rows("SELECT id, access FROM ad_accounts")},
                         {"71": "open", "72": "open", "73": ""})
        # What the owner linked is still read, with nothing to choose again.
        self.assertEqual([row["id"] for row in profit.accounts_read("tiktok")], ["71"])
        self.assertEqual(db.value("SELECT count(*) FROM searches"), 0)
        self.assertEqual((db.setting("merchant_account"), db.setting("sync_minutes")), (None, 60))
        self.assertEqual(db.value("SELECT count(*) FROM sqlite_master WHERE name LIKE 'merchant%'"), 0)

    def test_an_upgrade_that_fails_leaves_the_file_as_it_was(self):
        self.first_version()
        broken = (db.VERSIONS[0], "ALTER TABLE ad_accounts ADD COLUMN access TEXT; UPDATE nothing SET x=1;")
        with mock.patch.object(db, "VERSIONS", broken), self.assertRaises(sqlite3.OperationalError):
            db.rows("SELECT 1")
        self.assertEqual(db.value("SELECT access FROM ad_accounts WHERE id='71'"), "open")
        self.assertEqual(db.value("SELECT total FROM orders"), 50)


if __name__ == "__main__":
    unittest.main()
