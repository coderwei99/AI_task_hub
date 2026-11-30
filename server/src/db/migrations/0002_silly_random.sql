CREATE TABLE `chat_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`todoId` text NOT NULL,
	`userMessageId` text NOT NULL,
	`userContent` text NOT NULL,
	`status` text NOT NULL,
	`text` text DEFAULT '' NOT NULL,
	`revision` integer DEFAULT 0 NOT NULL,
	`result` text,
	`error` text,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	FOREIGN KEY (`todoId`) REFERENCES `todos`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `chat_runs_todoId_unique` ON `chat_runs` (`todoId`);