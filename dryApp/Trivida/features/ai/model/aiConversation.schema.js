const mongoose = require('mongoose');

const MessageSchema = new mongoose.Schema({
  id: { type: String, required: true, maxlength: 64 },
  text: { type: String, required: true, maxlength: 12000 },
  isBot: { type: Boolean, required: true },
}, { _id: false, strict: true });

const AIConversationSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  threadId: { type: String, required: true, maxlength: 64 },
  title: { type: String, required: true, maxlength: 100, default: 'Nouveau Chat' },
  messages: { type: [MessageSchema], default: [], validate: (messages) => messages.length <= 200 },
}, { timestamps: true, strict: true });

AIConversationSchema.index({ userId: 1, threadId: 1 }, { unique: true });
AIConversationSchema.index({ userId: 1, updatedAt: -1 });

module.exports = AIConversationSchema;
