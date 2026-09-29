-- Full-text index over segments.text. `trigram` matches any substring of 3+ characters, which
-- works for Chinese without word segmentation. External content: the text lives only in
-- `segments`; these triggers keep the index in step with every insert, update and delete
-- (including rows removed by ON DELETE CASCADE).
CREATE VIRTUAL TABLE `segments_fts` USING fts5(`text`, content='segments', content_rowid='id', tokenize='trigram');
--> statement-breakpoint
CREATE TRIGGER `segments_fts_insert` AFTER INSERT ON `segments` BEGIN
  INSERT INTO `segments_fts`(rowid, `text`) VALUES (new.`id`, new.`text`);
END;
--> statement-breakpoint
CREATE TRIGGER `segments_fts_delete` AFTER DELETE ON `segments` BEGIN
  INSERT INTO `segments_fts`(`segments_fts`, rowid, `text`) VALUES ('delete', old.`id`, old.`text`);
END;
--> statement-breakpoint
CREATE TRIGGER `segments_fts_update` AFTER UPDATE ON `segments` BEGIN
  INSERT INTO `segments_fts`(`segments_fts`, rowid, `text`) VALUES ('delete', old.`id`, old.`text`);
  INSERT INTO `segments_fts`(rowid, `text`) VALUES (new.`id`, new.`text`);
END;
