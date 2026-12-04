-- CreateTable
CREATE TABLE "PasswordResetSend" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PasswordResetSend_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PasswordResetSend_userId_createdAt_idx" ON "PasswordResetSend"("userId", "createdAt");

-- AddForeignKey
ALTER TABLE "PasswordResetSend" ADD CONSTRAINT "PasswordResetSend_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
