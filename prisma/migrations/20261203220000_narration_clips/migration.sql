-- CreateTable
CREATE TABLE "NarrationClip" (
    "hash" TEXT NOT NULL,
    "mp3" BYTEA NOT NULL,
    "seconds" DOUBLE PRECISION NOT NULL,
    "voice" TEXT NOT NULL,
    "characters" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NarrationClip_pkey" PRIMARY KEY ("hash")
);
