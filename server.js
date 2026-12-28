require("dotenv").config();

const express = require("express");
const mongoose = require("mongoose");
const cors = require("cors");
const path = require("path");
const fs = require("fs");

const OpenAI = require("openai").default;
const bcrypt = require("bcryptjs");
const http = require("http");
const { Server } = require("socket.io");
const multer = require("multer");
const crypto = require("crypto");
const nodemailer = require("nodemailer");

const app = express();
const uploadDir = path.join(__dirname, "uploads");
fs.mkdirSync(uploadDir, { recursive: true });
// 修复：将管理员Token改为环境变量
const ADMIN_TOKEN = process.env.ADMIN_TOKEN;
const ADMIN_USERNAME = process.env.ADMIN_USERNAME || "admin";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
const ADMIN_TOKEN_TTL_MS = Number(process.env.ADMIN_TOKEN_TTL_MS || 24 * 60 * 60 * 1000);
const USER_TOKEN_SECRET = process.env.USER_TOKEN_SECRET || ADMIN_TOKEN;
const KYC_RETRY_COOLDOWN_MS = 24 * 60 * 60 * 1000;
const SMTP_HOST = process.env.SMTP_HOST;
const SMTP_PORT = Number(process.env.SMTP_PORT || 587);
const SMTP_USER = process.env.SMTP_USER;
const SMTP_PASS = process.env.SMTP_PASS;
const SMTP_FROM = process.env.SMTP_FROM || SMTP_USER;
const SMTP_SECURE = process.env.SMTP_SECURE
  ? String(process.env.SMTP_SECURE).toLowerCase() === "true"
  : SMTP_PORT === 465;
const passwordResetMailer = SMTP_HOST && SMTP_USER && SMTP_PASS && SMTP_FROM
  ? nodemailer.createTransport({
      host: SMTP_HOST,
      port: SMTP_PORT,
      secure: SMTP_SECURE,
      auth: { user: SMTP_USER, pass: SMTP_PASS },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000
    })
  : null;
const PASSWORD_RESET_BASE_URL = (process.env.PASSWORD_RESET_BASE_URL || "https://www.quantai.fyi")
  .replace(/\/+$/, "");
const allowedOrigins = new Set([
  ...(process.env.CORS_ORIGIN || "")
  .split(",")
  .map(origin => origin.trim())
  .filter(Boolean),
  "https://www.quantai.fyi",
  "https://quantai.fyi"
]);
const corsOptions = {
  origin(origin, callback) {
    if (!origin || allowedOrigins.has(origin)) {
      return callback(null, true);
    }
    callback(new Error("Not allowed by CORS"));
  }
};

if (!ADMIN_TOKEN || !ADMIN_PASSWORD || !USER_TOKEN_SECRET) {
  console.warn("Security warning: ADMIN_TOKEN, ADMIN_PASSWORD, and USER_TOKEN_SECRET should be set in .env");
}

app.use(cors(corsOptions));
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

const publicRootFiles = new Set([
  "admin_login.html",
  "admin_mobile.css",
  "admin_notify.js",
  "ai_trading.html",
  "assistant_orders.html",
  "billing.html",
  "classic_trading.html",
  "config.js",
  "customer_service.html",
  "dashboard.html",
  "deposit.html",
  "edit_profile.html",
  "forgot.html",
  "index.html",
  "invite.html",
  "kyc.html",
  "kyc_verify.html",
  "login.html",
  "manifest.json",
  "market.html",
  "notifications.html",
  "order_management.html",
  "perpetual_billing.html",
  "perpetual_contracts.html",
  "portfolio.html",
  "profile.html",
  "records.html",
  "register.html",
  "reset_password.html",
  "security.html",
  "settings.html",
  "strategy.html",
  "support_chat.html",
  "sw.js",
  "token_yield.html",
  "trade.html",
  "trade_management.html",
  "transfer.html",
  "user_management.html",
  "user_notify.js",
  "withdraw.html",
  "withdraw_management.html",
  "yield_statement.html"
]);

app.use("/images", express.static(path.join(__dirname, "images")));

app.get("/:file", (req, res, next) => {
  const file = path.basename(req.params.file);
  if (!publicRootFiles.has(file)) {
    return next();
  }
  res.sendFile(path.join(__dirname, file));
});


const allowedHtmlPages = new Set([
  "admin_login.html",
  "ai_trading.html",
  "assistant_orders.html",
  "billing.html",
  "classic_trading.html",
  "customer_service.html",
  "dashboard.html",
  "deposit.html",
  "edit_profile.html",
  "forgot.html",
  "index.html",
  "invite.html",
  "kyc.html",
  "kyc_verify.html",
  "login.html",
  "market.html",
  "notifications.html",
  "order_management.html",
  "perpetual_billing.html",
  "perpetual_contracts.html",
  "portfolio.html",
  "profile.html",
  "records.html",
  "register.html",
  "reset_password.html",
  "security.html",
  "settings.html",
  "strategy.html",
  "support_chat.html",
  "token_yield.html",
  "trade.html",
  "trade_management.html",
  "transfer.html",
  "user_management.html",
  "withdraw.html",
  "withdraw_management.html",
  "yield_statement.html"
]);

app.get("/:page", (req, res, next) => {
  const page = path.basename(req.params.page);
  if (!allowedHtmlPages.has(page)) {
    return next();
  }
  res.sendFile(path.join(__dirname, page));
});


function base64UrlEncode(value) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function signToken(payload, secret) {
  const encodedPayload = base64UrlEncode(payload);
  const signature = crypto
    .createHmac("sha256", secret)
    .update(encodedPayload)
    .digest("base64url");
  return `${encodedPayload}.${signature}`;
}

function verifySignedToken(token, secret) {
  if (!token || !secret || !token.includes(".")) return null;

  try {
    const [encodedPayload, signature] = token.split(".");
    const expected = crypto
      .createHmac("sha256", secret)
      .update(encodedPayload)
      .digest("base64url");
    const signatureBuffer = Buffer.from(signature);
    const expectedBuffer = Buffer.from(expected);

    if (signatureBuffer.length !== expectedBuffer.length) return null;
    if (!crypto.timingSafeEqual(signatureBuffer, expectedBuffer)) return null;

    const payload = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8"));
    if (payload.exp && Date.now() > payload.exp) return null;
    return payload;
  } catch (err) {
    return null;
  }
}

function getBearerToken(req) {
  const header = req.headers.authorization || "";
  return header.startsWith("Bearer ") ? header.slice(7) : null;
}

const openai = process.env.OPENAI_API_KEY
  ? new OpenAI({ apiKey: process.env.OPENAI_API_KEY })
  : null;

app.get("/test-server", (req, res) => {
  res.send("THIS IS MY CURRENT SERVER JS");
});

app.get("/api/market/quotes", async (req, res) => {
  try {
    const symbols = req.query.symbols;

    if (!symbols) {
      return res.json({
        success: false,
        message: "Symbols missing"
      });
    }

    if (!process.env.TWELVE_API_KEY) {
      return res.json({
        success: false,
        message: "TWELVE_API_KEY missing on server"
      });
    }

    const url =
      "https://api.twelvedata.com/quote?symbol=" +
      encodeURIComponent(symbols) +
      "&apikey=" +
      process.env.TWELVE_API_KEY;

    console.log("TwelveData symbols:", symbols);
    console.log("TwelveData key exists:", !!process.env.TWELVE_API_KEY);

    const response = await fetch(url);
    const data = await response.json();
    console.log(JSON.stringify(data, null, 2));
    if (data && data.code === 401) {
      return res.json({
        success: false,
        message: "TwelveData API key invalid or missing",
        data
      });
    }

    res.json({
      success: true,
      data
    });

  } catch (err) {
    console.log("Market data error:", err);

    res.json({
      success: false,
      message: "Market data failed"
    });
  }
});

// 修复：添加用户认证中间件
async function authenticateUser(req, res, next) {
  const userToken = getBearerToken(req);
  const tokenPayload = verifySignedToken(userToken, USER_TOKEN_SECRET);
  const userId = tokenPayload?.userId || req.headers["user-id"] || req.params.id;
  if (!userId) {
    return res.status(401).json({ success: false, message: "User ID required" });
  }
  const user = await User.findById(userId);
  if (!user) {
    return res.status(401).json({ success: false, message: "User not found" });
  }
  if (tokenPayload && tokenPayload.userId !== user._id.toString()) {
    return res.status(403).json({ success: false, message: "Invalid user token" });
  }
  const accountStatus = normalizeAccountStatus(user.status);
  if (accountStatus === "blacklisted") {
    return res.status(403).json({ success: false, message: "Account is blacklisted" });
  }

  if (tokenPayload) {
    const loginEnv = getLoginEnvironment(req);
    if (shouldRefreshLoginSession(user, loginEnv)) {
      upsertLoginSession(user, loginEnv);
      await user.save();
    }
  }

  req.user = user;
  req.userId = userId;
  next();
}

function normalizeAccountStatus(status) {
  if (status === "blacklisted" || status === "拉黑") {
    return "blacklisted";
  }

  if (status === "frozen" || status === "冻结") {
    return "frozen";
  }

  return "active";
}

function isAssetFrozen(user) {
  return normalizeAccountStatus(user?.status) === "frozen";
}

function blockFrozenAssetAction(res) {
  return res.status(403).json({
    success: false,
    message: "Assets are frozen. Trading and withdrawals are disabled."
  });
}

function getClientIp(req) {
  const forwarded = String(req.headers["x-forwarded-for"] || "")
    .split(",")[0]
    .trim();
  return forwarded || req.headers["x-real-ip"] || req.socket?.remoteAddress || req.ip || "";
}

function getIpLoginZone(ip) {
  const cleanIp = String(ip || "").replace(/^::ffff:/, "");

  if (cleanIp.includes(".")) {
    return cleanIp.split(".").slice(0, 3).join(".");
  }

  if (cleanIp.includes(":")) {
    return cleanIp.split(":").slice(0, 4).join(":");
  }

  return cleanIp || "unknown";
}

function getLoginEnvironment(req) {
  const ip = getClientIp(req);
  const userAgent = String(req.headers["user-agent"] || "unknown");
  const ipZone = getIpLoginZone(ip);
  const userAgentHash = crypto
    .createHash("sha256")
    .update(userAgent)
    .digest("hex")
    .slice(0, 16);

  return {
    ip,
    ipZone,
    userAgent,
    userAgentHash,
    signature: `${ipZone}:${userAgentHash}`
  };
}

function normalizeWalletAddress(address) {
  return String(address || "").trim().toLowerCase();
}

function getWithdrawalAddressStatus(user, address) {
  const withdrawalAddress = normalizeWalletAddress(address);
  const boundEthAddress = normalizeWalletAddress(user?.ethWalletAddress || user?.walletAddress);

  if (!boundEthAddress) {
    return {
      status: "unbound",
      match: false,
      message: "No bound ETH wallet address"
    };
  }

  const match = Boolean(withdrawalAddress && withdrawalAddress === boundEthAddress);
  return {
    status: match ? "matched" : "mismatch",
    match,
    message: match ? "Withdrawal address matches bound ETH wallet" : "Withdrawal address does not match bound ETH wallet"
  };
}

function getActiveLoginSessions(user) {
  const cutoff = new Date(Date.now() - ADMIN_TOKEN_TTL_MS);
  return (Array.isArray(user?.loginSessions) ? user.loginSessions : [])
    .filter(session => session && session.signature && new Date(session.lastActive || session.loginAt || 0) >= cutoff);
}

function upsertLoginSession(user, loginEnv) {
  const sessions = getActiveLoginSessions(user);
  const now = new Date();
  const existing = sessions.find(session => session.signature === loginEnv.signature);

  if (existing) {
    existing.ip = loginEnv.ip;
    existing.ipZone = loginEnv.ipZone;
    existing.userAgentHash = loginEnv.userAgentHash;
    existing.lastActive = now;
  } else {
    sessions.push({
      signature: loginEnv.signature,
      ip: loginEnv.ip,
      ipZone: loginEnv.ipZone,
      userAgentHash: loginEnv.userAgentHash,
      loginAt: now,
      lastActive: now
    });
  }

  user.loginSessions = sessions.slice(-8);
}

function shouldRefreshLoginSession(user, loginEnv) {
  const existing = getActiveLoginSessions(user)
    .find(session => session.signature === loginEnv.signature);

  if (!existing) {
    return true;
  }

  const lastActiveAt = new Date(existing.lastActive || existing.loginAt || 0).getTime();
  return !lastActiveAt || Date.now() - lastActiveAt > 60 * 1000;
}

app.post("/api/tts", authenticateUser, async (req, res) => {
  try {
    if (!openai) {
      return res.status(503).json({
        success: false,
        message: "Voice service is not configured"
      });
    }

    const input = String(req.body?.text || "")
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 900);

    if (!input) {
      return res.status(400).json({
        success: false,
        message: "Text is required"
      });
    }

    const speech = await openai.audio.speech.create({
      model: "gpt-4o-mini-tts",
      voice: "marin",
      input,
      instructions: "Speak like a calm, confident human financial assistant. Use natural pacing, warm tone, short pauses, and avoid a robotic announcer style.",
      response_format: "mp3"
    });

    const audioBuffer = Buffer.from(await speech.arrayBuffer());

    res.setHeader("Content-Type", "audio/mpeg");
    res.setHeader("Cache-Control", "no-store");
    res.send(audioBuffer);
  } catch (err) {
    console.log("TTS error:", err);
    res.status(500).json({
      success: false,
      message: "Voice generation failed"
    });
  }
});


// 修复：添加用户认证
app.get("/api/users/:id", authenticateUser, async (req, res) => {
  try {
    const user = await User.findById(req.params.id);

    if (!user) {
      return res.json({
        success: false,
        message: "User not found"
      });
    }

    const kycStatus = await resolveUserKycStatus(user);
    const kycCooldown = await getKycRetryCooldown(user);

    res.json({
      success: true,
      user: {
        id: user._id,
        uid: user.uid || 20160,
        name: user.username || user.name,
        email: user.email,
        balance: user.asset || user.balance || 0,
        records: user.records || [],
        lockedAsset: user.lockedAsset || 0,
        vipAsset: user.vipAsset || 0,
        totalProfit: user.totalProfit || 0,
        todayProfit: user.todayProfit || 0,

        tokenProfit: user.tokenProfit || 0,

        tokenTodayProfit: user.tokenTodayProfit || 0,
        walletAddress: user.walletAddress || "",
        ethWalletAddress: user.ethWalletAddress || user.walletAddress || "",
        kyc: kycStatus,
        kycRetryAt: kycCooldown.retryAt,
        kycRetryRemainingMs: kycCooldown.remainingMs,
       status: user.status
      }
    });

  } catch (error) {
    res.json({
      success: false,
      message: "Failed to load user"
    });
  }
});

app.post("/api/users/wallet", authenticateUser, async (req, res) => {
  try {
    const walletAddress = String(req.body?.walletAddress || "").trim();

    if (!/^0x[a-fA-F0-9]{40}$/.test(walletAddress)) {
      return res.json({
        success: false,
        message: "Invalid ETH wallet address"
      });
    }

    req.user.walletAddress = walletAddress;
    req.user.ethWalletAddress = walletAddress;
    req.user.walletUpdatedAt = new Date();

    if (!Array.isArray(req.user.records)) {
      req.user.records = [];
    }

    req.user.records.push({
      type: "wallet_bind",
      message: `ETH wallet bound: ${walletAddress}`,
      timestamp: new Date()
    });

    await req.user.save();

    res.json({
      success: true,
      walletAddress,
      ethWalletAddress: walletAddress
    });
  } catch (error) {
    console.log("Wallet bind error:", error);
    res.json({
      success: false,
      message: "Failed to bind wallet"
    });
  }
});




app.post("/api/register", async (req, res) => {
  try {
    const { username, email, password } = req.body;

    if (!username || !email || !password) {
      return res.json({
        success: false,
        message: "Please fill in all fields."
      });
    }

    const existingUser = await User.findOne({ email });

    if (existingUser) {
      return res.json({
        success: false,
        message: "Email already registered."
      });
    }

    const hashedPassword = await bcrypt.hash(password, 10);

    const lastUser = await User.findOne().sort({ uid: -1 });

    const nextUid =
      lastUser && lastUser.uid
        ? lastUser.uid + 1
        : 20160;

    const newUser = await User.create({
      uid: nextUid,
      name: username,
      email,
      password: hashedPassword,
      asset: 0,
      balance: 0,
      vipAsset: 0,
      totalProfit: 0,
      status: "active",
      kyc: "未审核",
      records: []
    });

    res.json({
      success: true,
      message: "Registration successful.",
      user: {
        id: newUser._id,
        uid: newUser.uid,
        name: newUser.name,
        email: newUser.email,
        balance: newUser.asset || 0,
        status: newUser.status
      }
    });

  } catch (error) {
    console.log(error);

    res.json({
      success: false,
      message: "Registration failed."
    });
  }
});


app.put("/api/users/:id/restore", verifyAdmin, async (req, res) => {
    try {
        const userId = req.params.id;
        const user = await User.findById(userId);
        if (!user) return res.json({ success:false, message:"User not found" });

        user.status = "active";  
        await user.save();

        res.json({ success:true, message:"User restored successfully" });
    } catch(err){
        console.log(err);
        res.json({ success:false, message:"Restore failed" });
    }
});


app.put(
  "/api/users/:id/restore",
  verifyAdmin,
  async (req, res) => {
  const user = await User.findById(req.params.id);

  if (!user) {
    return res.status(404).json({
      success: false,
      message: "用户不存在"
    });
  }

  user.status = "active";

  if (!user.records) {
    user.records = [];
  }

  user.records.push("账户恢复正常");

  await user.save();

  res.json({
    success: true,
    data: user
  });
});

app.post("/api/login", async (req, res) => {
    try {
        const { email, password } = req.body;

        if (!email || !password) {
            return res.json({
                success: false,
                message: "Please enter email and password."
            });
        }

        const user = await User.findOne({ email });

        if (!user) {
            return res.json({
                success: false,
                message: "User not found."
            });
        }

        const isMatch = await bcrypt.compare(password, user.password);

        if (!isMatch) {
            return res.json({
                success: false,
                message: "Wrong password."
            });
        }

        const accountStatus = normalizeAccountStatus(user.status);

        if (accountStatus === "blacklisted") {
            return res.json({
                success: false,
                message: "Account is blacklisted."
            });
        }

        const loginEnv = getLoginEnvironment(req);
        const loginSecurity = user.loginSecurity || {};

        if (!loginSecurity.trustedSignature) {
            user.loginSecurity = {
                ...loginSecurity,
                trustedSignature: loginEnv.signature,
                trustedIpZone: loginEnv.ipZone,
                trustedUserAgentHash: loginEnv.userAgentHash,
                pendingSignature: "",
                pendingIp: "",
                pendingIpZone: "",
                pendingUserAgent: "",
                pendingUserAgentHash: "",
                pendingAt: null,
                approvedAt: new Date()
            };
            await user.save();
        } else if (loginSecurity.trustedSignature !== loginEnv.signature) {
            user.loginSecurity = {
                ...loginSecurity,
                pendingSignature: loginEnv.signature,
                pendingIp: loginEnv.ip,
                pendingIpZone: loginEnv.ipZone,
                pendingUserAgent: loginEnv.userAgent,
                pendingUserAgentHash: loginEnv.userAgentHash,
                pendingAt: new Date()
            };

            if (!Array.isArray(user.records)) {
                user.records = [];
            }

            user.records.push({
                type: "login_approval_required",
                message: `New login environment requires approval: ${loginEnv.ipZone}`,
                timestamp: new Date()
            });

            await user.save();

            return res.json({
                success: false,
                code: "LOGIN_APPROVAL_REQUIRED",
                message: "New login environment detected. Please wait for admin approval."
            });
        }

        const token = signToken({
            userId: user._id.toString(),
            type: "user",
            exp: Date.now() + ADMIN_TOKEN_TTL_MS
        }, USER_TOKEN_SECRET);

        upsertLoginSession(user, loginEnv);
        await user.save();

        res.json({
    success: true,
    message: "Login successful.",
    token,
    user: {
        id: user._id,
        uid: user.uid,
        name: user.username || user.name,
        email: user.email,
        balance: user.asset || user.balance || 0,
        status: accountStatus
    }
});

    } catch (error) {
        console.log(error);

        res.json({
            success: false,
            message: "Login failed."
        });
    }
});


async function authenticateUserOrAdmin(req, res, next) {
  const adminToken = req.headers["admin-token"] || getBearerToken(req);
  const adminPayload = verifySignedToken(adminToken, ADMIN_TOKEN);

  if (adminToken === ADMIN_TOKEN || (adminPayload && adminPayload.type === "admin")) {
    req.admin = adminPayload || { type: "admin" };
    return next();
  }

  return authenticateUser(req, res, next);
}

function getUploadBucket() {
  if (!mongoose.connection.db) {
    return null;
  }

  return new mongoose.mongo.GridFSBucket(mongoose.connection.db, {
    bucketName: "uploads"
  });
}

function makeUploadFilename(originalName = "image") {
  const safeName = path.basename(originalName).replace(/[^a-zA-Z0-9._-]/g, "_");
  return `${Date.now()}-${crypto.randomBytes(6).toString("hex")}-${safeName}`;
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 },
  fileFilter: function (req, file, cb) {
    if (!file.mimetype || !file.mimetype.startsWith("image/")) {
      return cb(new Error("Only image uploads are allowed"));
    }
    cb(null, true);
  }
});

app.post("/api/chat/upload", (req, res) => {
  upload.single("image")(req, res, async (err) => {
    if (err) {
      return res.status(400).json({
        success: false,
        message: err.message || "Image upload failed"
      });
    }

    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: "No image uploaded"
      });
    }

    const filename = makeUploadFilename(req.file.originalname);
    const bucket = getUploadBucket();

    if (!bucket) {
      return res.status(503).json({
        success: false,
        message: "Upload storage is not ready"
      });
    }

    try {
      await new Promise((resolve, reject) => {
        const stream = bucket.openUploadStream(filename, {
          contentType: req.file.mimetype,
          metadata: {
            originalName: req.file.originalname,
            size: req.file.size,
            uploadedAt: new Date()
          }
        });

        stream.on("finish", resolve);
        stream.on("error", reject);
        stream.end(req.file.buffer);
      });
    } catch (uploadErr) {
      console.log("GridFS upload error:", uploadErr);
      return res.status(500).json({
        success: false,
        message: "Image upload failed"
      });
    }

    console.log("Chat image uploaded:", filename);

    res.json({
      success: true,
      url: "/uploads/" + filename
    });
  });
});

let kycSubmissions = [];

const server = http.createServer(app);

const io = new Server(server, {
  cors: {
    origin: "*"
  }
});



app.get("/api/kyc/list", verifyAdmin, (req, res) => {
  res.json(kycSubmissions);
});

app.get("/uploads/:filename", async (req, res) => {
  const filename = path.basename(req.params.filename || "");
  const bucket = getUploadBucket();
  const diskPath = path.join(uploadDir, filename);

  if (!filename) {
    return res.status(404).send("Image not found");
  }

  if (bucket) {
    try {
      const files = await mongoose.connection.db
        .collection("uploads.files")
        .find({ filename })
        .sort({ uploadDate: -1 })
        .limit(1)
        .toArray();

      if (files.length > 0) {
        if (files[0].contentType) {
          res.type(files[0].contentType);
        }
        res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        return bucket.openDownloadStreamByName(filename).pipe(res);
      }
    } catch (err) {
      console.log("GridFS read error:", err);
    }
  }

  if (fs.existsSync(diskPath)) {
    return res.sendFile(diskPath);
  }

  return res.status(404).send("Image file is missing. Please upload it again.");
});

app.use("/uploads", express.static(uploadDir));

const PORT = process.env.PORT || 3000;

app.use(express.urlencoded({ extended: true }));

mongoose.connect(process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/ai_trading_admin")
.then(() => console.log("MongoDB connected"))
.catch(err => console.log("MongoDB error:", err));

const UserSchema = new mongoose.Schema({

  uid: Number,

  name: String,

  email: String,

  password: String,

  asset: {
    type: Number,
    default: 0
  },

  balance: {
    type: Number,
    default: 0
  },

  totalProfit: {
    type: Number,
    default: 0
  },

  lockedAsset: {
    type: Number,
    default: 0
  },

  tokenLocked: {
    type: Number,
    default: 0
  },

  tokenProfit: {
    type: Number,
    default: 0
  },

  tokenTodayProfit: {
    type: Number,
    default: 0
  },

  todayProfit: {
    type: Number,
    default: 0
  },

  status: {
    type: String,
    default: "active"
  },

  defaultTradeResultMode: {
    type: String,
    default: "profit"
  },

  loginSecurity: {
    trustedSignature: String,
    trustedIpZone: String,
    trustedUserAgentHash: String,
    pendingSignature: String,
    pendingIp: String,
    pendingIpZone: String,
    pendingUserAgent: String,
    pendingUserAgentHash: String,
    pendingAt: Date,
    approvedAt: Date
  },

  loginSessions: {
    type: Array,
    default: []
  },

  walletAddress: String,
  ethWalletAddress: String,
  walletUpdatedAt: Date,

  kyc: {
    type: String,
    default: "未审核"
  },

  records: {
    type: Array,
    default: []
  },

  financeStats: {
    dayKey: String,
    monthKey: String,
    todayRecharge: { type: Number, default: 0 },
    monthRecharge: { type: Number, default: 0 },
    todayWithdraw: { type: Number, default: 0 },
    monthWithdraw: { type: Number, default: 0 }
  },

  vipAsset: {
  type: Number,
  default: 0
},

  createdAt: {
    type: Date,
    default: Date.now
  }

});

const User = mongoose.model("User", UserSchema);

const KYC = mongoose.model("KYC", new mongoose.Schema({
  userId: String,
  uid: String,
  name: String,
  email: String,
  frontImage: String,
  faceImage: String,
  backImage: String,
  status: {
    type: String,
    default: "未审核"
  },
  createdAt: {
    type: Date,
    default: Date.now
  },
  reviewedAt: Date,
  rejectedAt: Date
}));

async function resolveUserKycStatus(user) {
  if (!user?._id) {
    return "未审核";
  }

  if (user.kyc === "已通过" || user.kyc === "已驳回") {
    return user.kyc;
  }

  const approvedKyc = await KYC.findOne({
    userId: user._id.toString(),
    status: { $in: ["已通过", "Approved"] }
  });

  if (approvedKyc) {
    user.kyc = "已通过";
    await user.save();
    return "已通过";
  }

  const pendingKyc = await KYC.findOne({
    userId: user._id.toString(),
    status: { $in: ["未审核", "Pending"] }
  });

  return pendingKyc ? "未审核" : (user.kyc || "未审核");
}

async function getKycRetryCooldown(user) {
  if (!user?._id) {
    return { remainingMs: 0, retryAt: null };
  }

  const rejectedKyc = await KYC.findOne({
    userId: user._id.toString(),
    status: { $in: ["已驳回", "Rejected"] }
  }).sort({ rejectedAt: -1, reviewedAt: -1, createdAt: -1 });

  if (!rejectedKyc) {
    return { remainingMs: 0, retryAt: null };
  }

  const rejectedAt = new Date(rejectedKyc.rejectedAt || rejectedKyc.reviewedAt || rejectedKyc.createdAt || 0).getTime();
  const retryAt = rejectedAt + KYC_RETRY_COOLDOWN_MS;
  const remainingMs = Math.max(0, retryAt - Date.now());

  return {
    remainingMs,
    retryAt: new Date(retryAt)
  };
}
  



const Order = mongoose.model("Order", new mongoose.Schema({
  id: String,
  user: String,
  type: String,
  coin: String,
  amount: Number,
  profit: Number,
  status: String,
  time: String,
  remark: String
}));

const Trade = mongoose.model("Trade", new mongoose.Schema({
  id: String,

  strategy: String,

  pair: String,

  direction: String,

  entryPrice: Number,

  currentPrice: Number,

  amount: Number,

  profit: Number,

  status: String,

  time: String
}));

const Withdrawal = mongoose.model("Withdrawal", new mongoose.Schema({
  userId: String,
  uid: String,
  email: String,
  address: String,
  boundEthAddress: String,
  addressMatchStatus: String,
  addressMatch: Boolean,
  addressWarning: String,
  amount: Number,
  network: String,
  time: String,
  status: {
    type: String,
    default: "Pending"
  },
  createdAt: {
    type: Date,
    default: Date.now
  }
}));

const ChatMessage = mongoose.model("ChatMessage", new mongoose.Schema({
  user: String,
  username: String,
  uid: String,
  serviceId: String,
  sender: String,
  type: String,
  message: String,
  imageUrl: String,
  time: String,
  createdAt: {
    type: Date,
    default: Date.now
  }
}));

let stats = {
  dayKey: "",
  monthKey: "",
  todayRecharge: 0,
  monthRecharge: 0,
  todayWithdraw: 0,
  monthWithdraw: 0
};

function getFinanceDateKeys(date = new Date()) {
  const d = new Date(date);
  return {
    dayKey: d.toISOString().slice(0, 10),
    monthKey: d.toISOString().slice(0, 7)
  };
}

function scanFinanceRecords(user) {
  const result = {
    todayRecharge: 0,
    monthRecharge: 0,
    todayWithdraw: 0,
    monthWithdraw: 0
  };

  const { dayKey, monthKey } = getFinanceDateKeys();
  const records = Array.isArray(user.records) ? user.records : [];

  for (const record of records) {
    if (!record || typeof record !== "object") continue;
    const amount = Number(record.amount || 0);
    if (!amount) continue;

    const recordDate = new Date(record.timestamp || record.createdAt || record.time || 0);
    if (Number.isNaN(recordDate.getTime())) continue;

    const recordKeys = getFinanceDateKeys(recordDate);

    if (record.type === "admin_recharge") {
      if (recordKeys.dayKey === dayKey) result.todayRecharge += amount;
      if (recordKeys.monthKey === monthKey) result.monthRecharge += amount;
    }

    if (record.type === "admin_withdraw") {
      if (recordKeys.dayKey === dayKey) result.todayWithdraw += amount;
      if (recordKeys.monthKey === monthKey) result.monthWithdraw += amount;
    }
  }

  return result;
}

function normalizeUserFinanceStats(user) {
  const { dayKey, monthKey } = getFinanceDateKeys();
  const current = user.financeStats || {};
  const scanned = scanFinanceRecords(user);

  user.financeStats = {
    dayKey,
    monthKey,
    todayRecharge: current.dayKey === dayKey ? Number(current.todayRecharge || 0) : scanned.todayRecharge,
    monthRecharge: current.monthKey === monthKey ? Number(current.monthRecharge || 0) : scanned.monthRecharge,
    todayWithdraw: current.dayKey === dayKey ? Number(current.todayWithdraw || 0) : scanned.todayWithdraw,
    monthWithdraw: current.monthKey === monthKey ? Number(current.monthWithdraw || 0) : scanned.monthWithdraw
  };

  return user.financeStats;
}

function addUserFinanceStat(user, kind, amount) {
  const financeStats = normalizeUserFinanceStats(user);

  if (kind === "recharge") {
    financeStats.todayRecharge += amount;
    financeStats.monthRecharge += amount;
  }

  if (kind === "withdraw") {
    financeStats.todayWithdraw += amount;
    financeStats.monthWithdraw += amount;
  }

  user.financeStats = financeStats;
}

function normalizeRuntimeStats() {
  const { dayKey, monthKey } = getFinanceDateKeys();

  if (stats.dayKey !== dayKey) {
    stats.todayRecharge = 0;
    stats.todayWithdraw = 0;
    stats.dayKey = dayKey;
  }

  if (stats.monthKey !== monthKey) {
    stats.monthRecharge = 0;
    stats.monthWithdraw = 0;
    stats.monthKey = monthKey;
  }

  return stats;
}

function calculateFinanceStats(users) {
  const result = {
    todayRecharge: 0,
    monthRecharge: 0,
    todayWithdraw: 0,
    monthWithdraw: 0
  };

  for (const user of users || []) {
    const financeStats = normalizeUserFinanceStats(user);
    result.todayRecharge += Number(financeStats.todayRecharge || 0);
    result.monthRecharge += Number(financeStats.monthRecharge || 0);
    result.todayWithdraw += Number(financeStats.todayWithdraw || 0);
    result.monthWithdraw += Number(financeStats.monthWithdraw || 0);
  }

  return result;
}

function mergeRuntimeAndPersistedStats(persistedStats) {
  const runtimeStats = normalizeRuntimeStats();

  return {
    todayRecharge: Math.max(Number(runtimeStats.todayRecharge || 0), Number(persistedStats.todayRecharge || 0)),
    monthRecharge: Math.max(Number(runtimeStats.monthRecharge || 0), Number(persistedStats.monthRecharge || 0)),
    todayWithdraw: Math.max(Number(runtimeStats.todayWithdraw || 0), Number(persistedStats.todayWithdraw || 0)),
    monthWithdraw: Math.max(Number(runtimeStats.monthWithdraw || 0), Number(persistedStats.monthWithdraw || 0))
  };
}

let tickets = [
  {
    id: "TCK1001",
    user: "Alice",
    email: "alice@example.com",
    type: "充值问题",
    priority: "高",
    status: "待处理",
    message: "充值 5000 USDT 后未到账",
    reply: "",
    time: "2026-05-21 14:20"
  }
];

let withdrawals = [];

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

/* 用户 */
app.get("/api/users", verifyAdmin, async (req, res) => {
  try {
    const users = await User.find();
    const persistedStats = calculateFinanceStats(users);
    res.json({
      success: true,
      data: users.map(user => {
        const obj = typeof user.toObject === "function" ? user.toObject() : { ...user };
        obj.status = normalizeAccountStatus(obj.status);
        obj.defaultTradeResultMode = normalizeTradeResultMode(obj.defaultTradeResultMode);
        obj.loginApprovalPending = Boolean(obj.loginSecurity?.pendingSignature);
        obj.pendingLoginIp = obj.loginSecurity?.pendingIp || "";
        obj.pendingLoginIpZone = obj.loginSecurity?.pendingIpZone || "";
        obj.pendingLoginAt = obj.loginSecurity?.pendingAt || null;
        const activeSessions = getActiveLoginSessions(obj);
        obj.activeLoginCount = activeSessions.length;
        obj.activeLoginZones = [...new Set(activeSessions.map(session => session.ipZone || session.ip || "").filter(Boolean))];
        obj.multiLogin = obj.activeLoginZones.length > 1 || activeSessions.length > 1;
        return obj;
      }),
      stats: mergeRuntimeAndPersistedStats(persistedStats)
    });
  } catch (error) {
    console.error("Load users API error:", error);
    res.status(500).json({ success: false, message: "Failed to load users. Check the database connection and server logs." });
  }
});

app.post("/api/users", verifyAdmin, async (req, res) => {
  const user = await User.create({
    ...req.body,
    asset: Number(req.body.asset || 0),
    register: new Date().toISOString().slice(0, 10),
    ip: "192.168.1." + Math.floor(Math.random() * 200),
    records: ["创建用户"]
  });

  res.json({ success: true, data: user });
});

app.delete("/api/users/:id", verifyAdmin, async (req, res) => {
  try {
    const user = await User.findById(req.params.id);

    if (!user) {
      return res.status(404).json({
        success: false,
        message: "User not found"
      });
    }

    await User.findByIdAndDelete(req.params.id);

    res.json({
      success: true,
      message: "User deleted"
    });
  } catch (err) {
    console.log("Delete user error:", err);
    res.status(500).json({
      success: false,
      message: "Delete user failed"
    });
  }
});

app.put("/api/users/:id/trade-result-mode", verifyAdmin, async (req, res) => {
  try {
    const user = await User.findById(req.params.id);

    if (!user) {
      return res.status(404).json({
        success: false,
        message: "User not found"
      });
    }

    const resultMode = normalizeTradeResultMode(req.body.mode);
    user.defaultTradeResultMode = resultMode;

    if (!Array.isArray(user.records)) {
      user.records = [];
    }

    user.records.push({
      type: "trade_result_mode",
      message: `Default trade result mode set to ${resultMode}`,
      timestamp: new Date()
    });

    await user.save();

    const runningPerpetualUpdate = await PerpetualContractOrder.updateMany(
      {
        userId: user._id.toString(),
        status: "Running"
      },
      {
        $set: {
          resultMode,
          profitRate: 0,
          priceChangeRate: 0,
          profit: 0,
          subTrades: []
        }
      }
    );

    res.json({
      success: true,
      data: user,
      updatedRunningOrders: runningPerpetualUpdate.modifiedCount || 0
    });
  } catch (err) {
    console.log("Set user trade result mode error:", err);
    res.status(500).json({
      success: false,
      message: "Set trade result mode failed"
    });
  }
});

app.put("/api/users/:id/approve-login", verifyAdmin, async (req, res) => {
  try {
    const user = await User.findById(req.params.id);

    if (!user) {
      return res.status(404).json({
        success: false,
        message: "User not found"
      });
    }

    const loginSecurity = user.loginSecurity || {};

    if (!loginSecurity.pendingSignature) {
      return res.json({
        success: false,
        message: "No pending login approval"
      });
    }

    user.loginSecurity = {
      ...loginSecurity,
      trustedSignature: loginSecurity.pendingSignature,
      trustedIpZone: loginSecurity.pendingIpZone,
      trustedUserAgentHash: loginSecurity.pendingUserAgentHash,
      pendingSignature: "",
      pendingIp: "",
      pendingIpZone: "",
      pendingUserAgent: "",
      pendingUserAgentHash: "",
      pendingAt: null,
      approvedAt: new Date()
    };

    if (!Array.isArray(user.records)) {
      user.records = [];
    }

    user.records.push({
      type: "login_approved",
      message: `New login environment approved: ${loginSecurity.pendingIpZone || loginSecurity.pendingIp || ""}`,
      timestamp: new Date()
    });

    await user.save();

    res.json({
      success: true,
      data: user
    });
  } catch (err) {
    console.log("Approve login error:", err);
    res.status(500).json({
      success: false,
      message: "Approve login failed"
    });
  }
});

app.get("/api/chat/history/:userId", authenticateUserOrAdmin, async (req, res) => {

  try {

    const requestedUserId = String(req.params.userId || "");

    if (!req.admin && (!req.user || String(req.user._id) !== requestedUserId)) {
      return res.status(403).json({
        success: false,
        message: "Forbidden"
      });
    }

    const list = await ChatMessage.find({
      user: requestedUserId
    }).sort({ createdAt: 1 });

    res.json({
      success: true,
      data: list
    });

  } catch (err) {

    res.json({
      success: false,
      message: "Failed to load chat history"
    });
  }
});

// 修复：添加金额验证
app.put("/api/users/:id/recharge", verifyAdmin, async (req, res) => {
  const amount = Number(req.body.amount);

  // 修复：金额验证
  if (amount <= 0 || amount > 1000000) {
    return res.status(400).json({
      success: false,
      message: "Invalid amount"
    });
  }

  const user = await User.findById(req.params.id);

  if (!user) {
    return res.status(404).json({
      success: false,
      message: "用户不存在"
    });
  }

  user.asset = Number(user.asset || 0) + amount;
  user.balance = user.asset;

  const totalAsset =
    Number(user.asset || 0) +
    Number(user.lockedAsset || 0);

  if (totalAsset > Number(user.vipAsset || 0)) {
    user.vipAsset = totalAsset;
  }

  if (!Array.isArray(user.records)) user.records = [];
  user.records.push({
    type: "admin_recharge",
    amount,
    message: `Admin recharge +${amount} USDT`,
    timestamp: new Date()
  });

  addUserFinanceStat(user, "recharge", amount);

  const runtimeStats = normalizeRuntimeStats();
  runtimeStats.todayRecharge += amount;
  runtimeStats.monthRecharge += amount;

  await user.save();

  res.json({
    success: true,
    data: user,
    stats: runtimeStats
  });
});

app.put("/api/users/:id/profile", authenticateUser, async (req, res) => {
  try {
    const { name, email, phone } = req.body;

    const user = await User.findById(req.params.id);

    if (!user) {
      return res.json({
        success: false,
        message: "User not found"
      });
    }

    user.name = name || user.name;
    user.email = email || user.email;
    user.phone = phone || user.phone;

    await user.save();

    res.json({
      success: true,
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        phone: user.phone,
        balance: user.asset || 0,
        uid: user.uid || ""
      }
    });

  } catch (err) {
    console.log(err);
    res.json({
      success: false,
      message: "Update profile failed"
    });
  }
});

app.put("/api/users/:id/withdraw", verifyAdmin, async (req, res) => {
  try {
    const amount = Number(req.body.amount);

    if (!Number.isFinite(amount) || amount <= 0) {
      return res.status(400).json({
        success: false,
        message: "Please enter a valid withdrawal amount"
      });
    }

    const user = await User.findById(req.params.id);

    if (!user) {
      return res.status(404).json({
        success: false,
        message: "User not found"
      });
    }

    if (isAssetFrozen(user)) {
      return blockFrozenAssetAction(res);
    }

    const availableBalance = Number(user.asset ?? user.availableBalance ?? user.balance ?? 0);

    if (amount > availableBalance) {
      return res.status(400).json({
        success: false,
        message: "Insufficient available balance"
      });
    }

    user.asset = availableBalance - amount;
    user.balance = user.asset;

    if (!Array.isArray(user.records)) user.records = [];
    user.records.push({
      type: "admin_withdraw",
      amount,
      message: `Admin withdraw -${amount} USDT`,
      timestamp: new Date()
    });

    addUserFinanceStat(user, "withdraw", amount);

    const runtimeStats = normalizeRuntimeStats();
    runtimeStats.todayWithdraw += amount;
    runtimeStats.monthWithdraw += amount;

    await user.save();
    res.json({ success: true, data: user, stats: runtimeStats });
  } catch (err) {
    console.log("Admin withdraw error:", err);
    res.status(500).json({
      success: false,
      message: "Admin withdraw failed"
    });
  }
});

 app.put(
  "/api/users/:id/freeze",
  verifyAdmin,
  async (req, res) => {

  const user =
  await User.findById(req.params.id);

  if (!user) {
    return res.status(404).json({ success: false, message: "用户不存在" });
  }

  const currentStatus = normalizeAccountStatus(user.status);
  user.status = currentStatus === "frozen" ? "active" : "frozen";

  if (!Array.isArray(user.records)) {
    user.records = [];
  }

  user.records.push(user.status === "frozen" ? "资产冻结：禁止交易和提现" : "资产解冻：恢复交易和提现");

  await user.save();
  res.json({ success: true, data: user });
});

app.put(
  "/api/users/:id/blacklist",
  verifyAdmin,
  async (req, res) => {
  const user = await User.findById(req.params.id);

  if (!user) {
    return res.status(404).json({ success: false, message: "用户不存在" });
  }

  user.status = "blacklisted";
  if (!Array.isArray(user.records)) {
    user.records = [];
  }

  user.records.push("账户拉黑");

  await user.save();
  res.json({ success: true, data: user });
});

/* KYC */
app.post("/api/kyc/submit", authenticateUser, async (req, res) => {
  try {
    const user = req.user;
    const { frontImage, backImage, faceImage, imageUrl } = req.body;

    const docFront = frontImage || imageUrl || "";
    const docBack = backImage || "";
    const docFace = faceImage || "";

    if (!docFront && !docBack && !docFace) {
      return res.json({
        success: false,
        message: "Please upload at least one document image"
      });
    }

    const approvedKyc = await KYC.findOne({
      userId: user._id.toString(),
      status: { $in: ["已通过", "Approved"] }
    });

    if (user.kyc === "已通过" || approvedKyc) {
      return res.json({
        success: false,
        message: "KYC is already approved"
      });
    }

    const kycCooldown = await getKycRetryCooldown(user);
    if (kycCooldown.remainingMs > 0) {
      return res.json({
        success: false,
        code: "KYC_RETRY_COOLDOWN",
        message: "KYC was rejected. Please wait 24 hours before uploading again.",
        retryAt: kycCooldown.retryAt,
        remainingMs: kycCooldown.remainingMs
      });
    }

    const existing = await KYC.findOne({
      userId: user._id.toString(),
      status: { $in: ["未审核", "Pending", "已驳回", "Rejected"] }
    }).sort({ createdAt: -1 });

    const payload = {
      userId: user._id.toString(),
      uid: user.uid || "",
      name: user.name || user.username || "",
      email: user.email || "",
      frontImage: docFront || existing?.frontImage || "",
      backImage: docBack || existing?.backImage || "",
      faceImage: docFace || existing?.faceImage || "",
      status: "未审核",
      createdAt: new Date(),
      reviewedAt: null,
      rejectedAt: null
    };

    const item = existing
      ? await KYC.findByIdAndUpdate(existing._id, payload, { new: true })
      : await KYC.create(payload);

    user.kyc = "未审核";
    if (!user.records) user.records = [];
    user.records.push({
      message: "KYC submitted for review",
      timestamp: new Date()
    });
    await user.save();

    res.json({
      success: true,
      message: "KYC submitted successfully",
      data: item
    });
  } catch (err) {
    console.log("KYC submit error:", err);
    res.json({
      success: false,
      message: "KYC submission failed"
    });
  }
});

app.get("/api/kyc", verifyAdmin, async (req, res) => {
  const list = await KYC.find();
  res.json({ success: true, data: list });
});

app.put("/api/kyc/:id/approve", verifyAdmin, async (req, res) => {
  try {
    const item = await KYC.findByIdAndUpdate(
      req.params.id,
      { status: "已通过", reviewedAt: new Date(), rejectedAt: null },
      { new: true }
    );

    if (!item) {
      return res.json({ success: false, message: "KYC record not found" });
    }

    await User.findByIdAndUpdate(item.userId, { kyc: "已通过" });

    res.json({ success: true, data: item });
  } catch (err) {
    console.log("KYC approve error:", err);
    res.json({ success: false, message: "KYC approval failed" });
  }
});

app.put("/api/kyc/:id/reject", verifyAdmin, async (req, res) => {
  try {
    const item = await KYC.findByIdAndUpdate(
      req.params.id,
      { status: "已驳回", reviewedAt: new Date(), rejectedAt: new Date() },
      { new: true }
    );

    if (!item) {
      return res.json({ success: false, message: "KYC record not found" });
    }

    await User.findByIdAndUpdate(item.userId, { kyc: "已驳回" });

    res.json({ success: true, data: item });
  } catch (err) {
    console.log("KYC reject error:", err);
    res.json({ success: false, message: "KYC rejection failed" });
  }
});

/* 订单 */
app.get("/api/orders", verifyAdmin, async (req, res) => {
  const orders = await Order.find();
  res.json({ success: true, data: orders });
});

app.put("/api/orders/:id/complete", verifyAdmin, async (req, res) => {
  const order = await Order.findOneAndUpdate(
    { id: req.params.id },
    { status: "已完成", remark: "订单已完成" },
    { new: true }
  );

  res.json({ success: true, data: order });
});

app.put("/api/orders/:id/cancel", verifyAdmin, async (req, res) => {
  const order = await Order.findOneAndUpdate(
    { id: req.params.id },
    { status: "已取消", remark: "订单已取消" },
    { new: true }
  );

  res.json({ success: true, data: order });
});


/* AI Quant 订单模型 */

const AIQuantOrder = mongoose.model("AIQuantOrder", new mongoose.Schema({
  userId: String,
  username: String,
  market: String,
  product: String,
  level: String,
  assistantType: String,
  clientTimeZone: String,
  strategy: String,
  amount: Number,
  profitRate: Number,
  profit: Number,
  finalRate: Number,
  manualRate: Number,
  resultMode: {
    type: String,
    default: "profit"
  },

  subTrades: {
  type: Array,
  default: []
},
  status: String,
  startTime: Date,
  endTime: Date,
  completedAt: Date,
  createdAt: {
    type: Date,
    default: Date.now
  }
}));

function publicAIQuantOrder(order) {
  const obj = typeof order.toObject === "function" ? order.toObject() : { ...order };

  if (obj.status !== "Completed") {
    if (obj.assistantType === "AI Assistant" && obj.strategy === "Long-Term AI Wealth Plan") {
      const visibleTrades = getVisibleSubTrades(obj);
      const liveRate = getSubTradeTotalRate(visibleTrades);

      obj.subTrades = visibleTrades;
      obj.profitRate = liveRate;
      obj.profit = Number((Number(obj.amount || 0) * liveRate / 100).toFixed(2));
      obj.finalRate = 0;
    } else {
      obj.profit = 0;
      obj.profitRate = 0;
      obj.finalRate = 0;
      obj.subTrades = [];
    }

    obj.completedAt = null;
  } else {
    obj.subTrades = sanitizeSubTradesForOrderSession(obj);
  }

  return obj;
}

const TokenYieldOrder = mongoose.model("TokenYieldOrder", new mongoose.Schema({

  userId: String,

  planName: String,

  amount: Number,

  days: Number,

  rate: Number,

  variableYield: Boolean,

  profit: Number,

  status: String,

  startTime: Date,

  endTime: Date,

  createdAt: {
    type: Date,
    default: Date.now
  }

}));

// Rates describe the projected return over the full term. Each weekly rate
// applies only to the time the order spends in that week.
const TOKEN_YIELD_TIME_ZONE = "America/New_York";
const TOKEN_YIELD_PLANS = {
  "Starter Yield": { days: 10, minAmount: 10000, minRate: 3, maxRate: 7 },
  "Advanced Yield": { days: 15, minAmount: 20000, minRate: 4, maxRate: 10 },
  "Pro Yield": { days: 30, minAmount: 50000, minRate: 6, maxRate: 15 },
  "Institutional Yield": { days: 90, minAmount: 100000, minRate: 10, maxRate: 20 }
};

function getTokenYieldWeek(date) {
  const parts = getDatePartsInTimeZone(TOKEN_YIELD_TIME_ZONE, date);
  const calendar = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
  calendar.setUTCDate(calendar.getUTCDate() - (calendar.getUTCDay() + 6) % 7);
  const start = getZonedMidnightUtc(TOKEN_YIELD_TIME_ZONE, calendar.getUTCFullYear(), calendar.getUTCMonth() + 1, calendar.getUTCDate());
  const next = new Date(calendar);
  next.setUTCDate(next.getUTCDate() + 7);
  const end = getZonedMidnightUtc(TOKEN_YIELD_TIME_ZONE, next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate());
  return { key: calendar.toISOString().slice(0, 10), start, end };
}

function getTokenYieldWeeklyRate(planName, date = new Date()) {
  const plan = TOKEN_YIELD_PLANS[planName];
  if (!plan) return 0;
  const week = getTokenYieldWeek(date);
  const hash = crypto.createHash("sha256").update(`token-yield:${planName}:${week.key}`).digest();
  const fraction = hash.readUInt32BE(0) / 0xffffffff;
  return Math.round((plan.minRate + fraction * (plan.maxRate - plan.minRate)) * 100) / 100;
}

function calculateTokenYield(order, until = new Date()) {
  const plan = TOKEN_YIELD_PLANS[order.planName];
  const start = new Date(order.startTime || order.createdAt).getTime();
  const end = new Date(order.endTime).getTime();
  const amount = Number(order.amount || 0);
  if (!plan || !Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    return { rate: Number(order.rate || 0), profit: Number(order.profit || 0), accruedProfit: Number(order.profit || 0) };
  }
  const cutoff = Math.min(end, Math.max(start, new Date(until).getTime()));
  const variableFrom = start;
  let cursor = start, accrued = 0;
  while (cursor < cutoff) {
    const week = getTokenYieldWeek(new Date(cursor));
    const segmentEnd = Math.min(cutoff, week.end.getTime(), cursor < variableFrom ? variableFrom : Infinity);
    if (segmentEnd <= cursor) break;
    const rate = cursor < variableFrom ? Number(order.rate || 0) : getTokenYieldWeeklyRate(order.planName, new Date(cursor));
    accrued += rate * (segmentEnd - cursor);
    cursor = segmentEnd;
  }
  const rate = cutoff >= end ? accrued / (end - start) :
    (cutoff < variableFrom ? Number(order.rate || 0) : getTokenYieldWeeklyRate(order.planName, new Date(cutoff)));
  const profit = Math.round(amount * accrued / (end - start)) / 100;
  return { rate: Math.round(rate * 100) / 100, profit, accruedProfit: profit };
}

const PerpetualContractOrder = mongoose.model("PerpetualContractOrder", new mongoose.Schema({
  userId: String,
  username: String,
  uid: String,
  market: String,
  product: String,
  symbol: String,
  direction: String,
  mode: String,
  leverage: Number,
  margin: Number,
  positionSize: Number,
  durationSeconds: Number,
  tradeCount: Number,
  entryPrice: Number,
  exitPrice: Number,
  priceChangeRate: Number,
  profitRate: Number,
  profit: Number,
  resultMode: {
    type: String,
    default: "profit"
  },
  subTrades: {
    type: Array,
    default: []
  },
  status: String,
  startTime: Date,
  endTime: Date,
  completedAt: Date,
  createdAt: {
    type: Date,
    default: Date.now
  }
}));

const perpetualProducts = {
  Crypto: [
    { product: "Bitcoin", symbol: "BTC/USDT", price: 76320 },
    { product: "Ethereum", symbol: "ETH/USDT", price: 3815 },
    { product: "Solana", symbol: "SOL/USDT", price: 168 },
    { product: "XRP", symbol: "XRP/USDT", price: 2.45 },
    { product: "BNB", symbol: "BNB/USDT", price: 691 },
    { product: "Uniswap", symbol: "UNI/USDT", price: 9.8 },
    { product: "Dogecoin", symbol: "DOGE/USDT", price: 0.18 }
  ],
  Stocks: [
    { product: "BVDA", symbol: "BVDA", price: 128 },
    { product: "Tesla", symbol: "TSLA", price: 248 },
    { product: "Apple", symbol: "AAPL", price: 230 },
    { product: "NVIS", symbol: "NVIS", price: 42 },
    { product: "SHX", symbol: "SHX", price: 68 },
    { product: "Alphabet", symbol: "GOOGL", price: 165 }
  ],
  Funds: [
    { product: "SPDR S&P 500 ETF", symbol: "SPY", price: 545 },
    { product: "Invesco QQQ Trust", symbol: "QQQ", price: 475 },
    { product: "Vanguard Total Stock Market", symbol: "VTI", price: 270 },
    { product: "iShares MSCI Emerging Markets", symbol: "EEM", price: 42 },
    { product: "iShares 20+ Year Treasury Bond", symbol: "TLT", price: 95 }
  ],
  Futures: [
    { product: "Gold Futures", symbol: "GOLD", price: 2350 },
    { product: "Silver Futures", symbol: "SILVER", price: 29 },
    { product: "Crude Oil Futures", symbol: "CL", price: 78 },
    { product: "Brent Oil Futures", symbol: "BREBTOIL", price: 82 }
  ]
};

function getPerpetualProduct(market, symbol) {
  const list = perpetualProducts[market] || [];
  return list.find(item => item.symbol === symbol) || null;
}

// Binance Futures 24h ticker is refreshed on demand and shared between clients.
// Binance's ticker stream updates continuously; a short cache prevents each
// browser poll from creating a separate upstream request.
let perpetualCryptoTickerCache = { fetchedAt: 0, data: null };
let perpetualCryptoTickerRequest = null;
async function getPerpetualCryptoTickers() {
  if (perpetualCryptoTickerCache.data && Date.now() - perpetualCryptoTickerCache.fetchedAt < 1000) {
    return perpetualCryptoTickerCache.data;
  }
  if (perpetualCryptoTickerRequest) return perpetualCryptoTickerRequest;
  perpetualCryptoTickerRequest = (async () => {
    try {
      const response = await fetch("https://fapi.binance.com/fapi/v1/ticker/24hr", {
        signal: AbortSignal.timeout(4000)
      });
      if (!response.ok) throw new Error(`Binance ticker returned ${response.status}`);
      const tickers = await response.json();
      const data = new Map(tickers.map(ticker => [ticker.symbol, {
        price: Number(ticker.lastPrice),
        change: Number(ticker.priceChangePercent),
        source: "Binance Futures"
      }]));
      perpetualCryptoTickerCache = { fetchedAt: Date.now(), data };
      return data;
    } catch (error) {
      console.warn("Load Binance perpetual prices failed:", error.message);
      try {
        const response = await fetch(
          "https://api.kraken.com/0/public/Ticker?pair=XBTUSD,ETHUSD,SOLUSD,XRPUSD,BNBUSD,UNIUSD,DOGEUSD",
          { signal: AbortSignal.timeout(4000) }
        );
        if (!response.ok) throw new Error(`Kraken ticker returned ${response.status}`);
        const result = await response.json();
        if (Array.isArray(result.error) && result.error.length) {
          throw new Error(result.error.join(", "));
        }

        const pairs = {
          BTCUSDT: "XXBTZUSD",
          ETHUSDT: "XETHZUSD",
          SOLUSDT: "SOLUSD",
          XRPUSDT: "XXRPZUSD",
          BNBUSDT: "BNBUSD",
          UNIUSDT: "UNIUSD",
          DOGEUSDT: "XDGUSD"
        };
        const data = new Map();
        for (const [symbol, pair] of Object.entries(pairs)) {
          const quote = result.result?.[pair];
          const price = Number(quote?.c?.[0]);
          const open = Number(quote?.o);
          if (price > 0) {
            data.set(symbol, {
              price,
              change: open > 0 ? ((price / open) - 1) * 100 : 0,
              source: "Kraken"
            });
          }
        }
        if (!data.size) throw new Error("Kraken returned no supported crypto prices");
        perpetualCryptoTickerCache = { fetchedAt: Date.now(), data };
        console.warn("Using Kraken crypto prices because Binance is unavailable");
        return data;
      } catch (fallbackError) {
        console.warn("Load Kraken fallback prices failed:", fallbackError.message);
        return perpetualCryptoTickerCache.data || new Map();
      }
    } finally {
      perpetualCryptoTickerRequest = null;
    }
  })();
  return perpetualCryptoTickerRequest;
}

async function getPerpetualProductsWithLivePrices() {
  const tickers = await getPerpetualCryptoTickers();
  return Object.fromEntries(Object.entries(perpetualProducts).map(([market, items]) => [
    market,
    items.map(item => {
      if (market !== "Crypto") return item;
      const ticker = tickers.get(item.symbol.replace("/", ""));
      return ticker?.price > 0
        ? { ...item, price: ticker.price, changePercent: ticker.change, priceSource: ticker.source || "Binance Futures" }
        : item;
    })
  ]));
}

async function getPerpetualProductPrice(market, product) {
  if (market === "Crypto") {
    const ticker = (await getPerpetualCryptoTickers()).get(product.symbol.replace("/", ""));
    if (ticker?.price > 0) return ticker.price;
  }
  return Number(product.price || 0);
}

function randomBetween(min, max) {
  return min + Math.random() * (max - min);
}

function getPerpetualLivePrice(order, now = new Date()) {
  if (!order) return 0;
  const liveTicker = order.market === "Crypto"
    ? perpetualCryptoTickerCache.data?.get(String(order.symbol || "").replace("/", ""))
    : null;
  if (liveTicker?.price > 0) return liveTicker.price;
  const product = getPerpetualProduct(order.market, order.symbol);
  const basePrice = Number(order.entryPrice || product?.price || 0);
  if (!basePrice) return 0;

  const startTime = new Date(order.startTime || order.createdAt || now).getTime();
  const elapsedSeconds = Math.max(0, (new Date(now).getTime() - startTime) / 1000);
  const seed = String(order._id || order.symbol || order.product || "")
    .split("")
    .reduce((sum, char) => sum + char.charCodeAt(0), 0);
  const wave = Math.sin(elapsedSeconds / 8 + seed) * 0.18
    + Math.sin(elapsedSeconds / 3.7 + seed / 7) * 0.08;

  return Number((basePrice * (1 + wave / 100)).toFixed(4));
}

function publicPerpetualOrder(order) {
  const obj = typeof order.toObject === "function" ? order.toObject() : { ...order };
  if (obj.status !== "Completed") {
    obj.currentPrice = getPerpetualLivePrice(obj);
    obj.livePrice = obj.currentPrice;
    obj.exitPrice = null;
    obj.priceChangeRate = 0;
    obj.profitRate = 0;
    obj.profit = 0;
    obj.completedAt = null;
  }
  return obj;
}

function getPerpetualProfitRate(durationSeconds, mode) {
  const seconds = Number(durationSeconds || 60);
  const range = seconds === 120
    ? { min: 13, max: 17 }
    : { min: 8, max: 12 };
  const rate = randomBetween(range.min, range.max);
  return Number(applyTradeResultMode(rate, mode).toFixed(2));
}

function generateAISmartPerpetualTrades(totalProfitRate, startedAt = new Date()) {
  const directions = ["Long", "Short"];
  const weights = Array.from({ length: 5 }, () => randomBetween(0.7, 1.3));
  const totalWeight = weights.reduce((sum, value) => sum + value, 0);
  let allocated = 0;

  return weights.map((weight, index) => {
    const isLast = index === weights.length - 1;
    const rate = isLast
      ? Number((totalProfitRate - allocated).toFixed(2))
      : Number((totalProfitRate * weight / totalWeight).toFixed(2));
    allocated += rate;

    return {
      no: index + 1,
      direction: directions[Math.floor(Math.random() * directions.length)],
      profitRate: rate,
      result: rate >= 0 ? "Profit" : "Loss",
      time: new Date(startedAt.getTime() + (index + 1) * 6 * 60 * 1000)
    };
  });
}

async function settlePerpetualContractOrder(order, user) {
  if (!order || order.status === "Completed") return order;

  const product = getPerpetualProduct(order.market, order.symbol);
  const basePrice = Number(order.entryPrice || product?.price || 100);
  const directionFactor = order.direction === "Short" ? -1 : 1;
  const leverage = Math.max(1, Number(order.leverage || 1));
  const isAISmart = order.mode === "AI Smart";
  const profitRate = isAISmart
    ? Number(applyTradeResultMode(randomBetween(9, 10), order.resultMode).toFixed(2))
    : getPerpetualProfitRate(order.durationSeconds, order.resultMode);
  const priceChangeRate = Number(((profitRate / leverage) * directionFactor).toFixed(4));
  const exitPrice = Number((basePrice * (1 + priceChangeRate / 100)).toFixed(4));
  let profit = Number((Number(order.margin || 0) * profitRate / 100).toFixed(2));
  profit = Math.max(-Number(order.margin || 0), profit);

  order.exitPrice = exitPrice;
  order.priceChangeRate = priceChangeRate;
  order.profitRate = profitRate;
  order.profit = profit;
  if (isAISmart && (!Array.isArray(order.subTrades) || order.subTrades.length === 0)) {
    order.subTrades = generateAISmartPerpetualTrades(profitRate, order.startTime || new Date());
    order.tradeCount = 5;
  }
  order.status = "Completed";
  order.completedAt = new Date();

  if (user) {
    const margin = Number(order.margin || 0);
    user.lockedAsset = Math.max(0, Number(user.lockedAsset || 0) - margin);
    user.asset = Number(user.asset || 0) + margin + profit;
    user.balance = user.asset;
    user.totalProfit = Number(user.totalProfit || 0) + profit;
    user.todayProfit = Number(user.todayProfit || 0) + profit;

    if (!Array.isArray(user.records)) user.records = [];
    user.records.push({
      type: "perpetual_contract",
      amount: margin,
      profit,
      message: `${isAISmart ? "AI Smart Perpetual" : "Perpetual"} ${order.direction} ${order.symbol} ${order.durationSeconds}s ${order.leverage}x completed ${profit >= 0 ? "+" : ""}${profit.toFixed(2)} USDT (${profitRate >= 0 ? "+" : ""}${profitRate.toFixed(2)}%)`,
      timestamp: new Date()
    });

    await user.save();
  }

  await order.save();
  return order;
}

/* 后台订单接口 */

app.get("/api/admin/trade-orders", verifyAdmin, async (req, res) => {

  try {

    const aiOrders =
    await AIQuantOrder.find()
    .sort({ createdAt: -1 });

    const tokenOrders =
    await TokenYieldOrder.find()
    .sort({ createdAt: -1 });

    const perpetualOrders =
    await PerpetualContractOrder.find()
    .sort({ createdAt: -1 });

    const users = await User.find();

    const userMap = {};

    users.forEach(user => {
      userMap[user._id.toString()] = user;
    });

    const aiList = aiOrders.map(order => {

      const user =
      userMap[order.userId] || {};

      return {

        id: order._id,

        userId: order.userId,

        uid: user.uid || "",

        user:
        user.name ||
        order.username ||
        user.email ||
        "Unknown",

        email: user.email || "",

        type:
        order.assistantType === "AI Assistant"
        ? "AI Assistant"
       : "AI Quant",

        source: "ai",

        coin:
         order.strategy ||
         order.product ||
         "",

        amount: order.amount || 0,

        profit: order.status === "Completed" ? (order.profit || 0) : 0,

        rate: order.status === "Completed" ? (order.profitRate || 0) : 0,

        resultMode: order.resultMode || "profit",

        status: order.status || "",

        time:
        new Date(order.createdAt)
        .toLocaleString(),

        remark:
        (order.market || "") +
        " / " +
        (order.level || "")
      };
    });

    const tokenList =
    tokenOrders.map(order => {

      const user =
      userMap[order.userId] || {};

      return {

        id: order._id,

        userId: order.userId,

        uid: user.uid || "",

        user:
        user.name ||
        user.email ||
        "Unknown",

        email: user.email || "",

        type: "Token Yield",

        source: "token",

        coin: order.planName || "",

        amount: order.amount || 0,

        profit: order.profit || 0,

        rate: order.rate || 0,

        status: order.status || "",

        time:
        new Date(order.createdAt)
        .toLocaleString(),

        remark:
        (order.days || 0) +
        " days"
      };
    });

    const perpetualList =
    perpetualOrders.map(order => {
      const user =
      userMap[order.userId] || {};

      return {
        id: order._id,
        userId: order.userId,
        uid: user.uid || order.uid || "",
        user:
        user.name ||
        order.username ||
        user.email ||
        "Unknown",
        email: user.email || "",
        type: order.mode === "AI Smart" ? "AI Smart Perpetual" : "Perpetual Contract",
        source: "perpetual",
        coin: `${order.symbol || ""} ${order.direction || ""} ${order.leverage || 1}x`,
        amount: order.margin || 0,
        profit: order.status === "Completed" ? (order.profit || 0) : 0,
        rate: order.status === "Completed" ? (order.profitRate || 0) : 0,
        status: order.status || "",
        time:
        new Date(order.createdAt)
        .toLocaleString(),
        remark:
        order.mode === "AI Smart"
        ? `${order.market || ""} / 5 trades / 30 min / position ${order.positionSize || 0} USDT`
        : `${order.market || ""} / ${order.durationSeconds || 0}s / position ${order.positionSize || 0} USDT`
      };
    });

    res.json({
      success: true,
      data: [...aiList, ...tokenList, ...perpetualList]
    });

  } catch (err) {

    console.log(err);

    res.json({
      success: false,
      message: "Failed to load trade orders"
    });

  }

});

/* AI Quant 收益配置 */

const aiQuantRates = {
  "Basic Quant": {
    week1: { min: 8, max: 10 },
    afterWeek1: { min: 3, max: 5 },
    weeklyLimit: 2,
    minBalance: 100,
    maxBalance: 9999
  },

  "Advanced Quant": {
    week1: { min: 8, max: 10 },
    afterWeek1: { min: 4, max: 6 },
    weeklyLimit: 3,
    minBalance: 10000,
    maxBalance: 49999
  },

  "Quantum Quant": {
    week1: { min: 8, max: 10 },
    afterWeek1: { min: 5, max: 7 },
    weeklyLimit: 4,
    minBalance: 50000,
    maxBalance: 99999
  },

  "Pro Quant": {
    week1: { min: 8, max: 10 },
    afterWeek1: { min: 6, max: 8 },
    weeklyLimit: 20,
    minBalance: 100000,
    maxBalance: 299999
  },

  "Institutional Quant": {
    week1: { min: 8, max: 10 },
    afterWeek1: { min: 7, max: 9 },
    weeklyLimit: 25,
    minBalance: 300000,
    maxBalance: 799999
  },

  "Elite Quant": {
    week1: { min: 8, max: 10 },
    afterWeek1: { min: 8, max: 10 },
    weeklyLimit: 30,
    minBalance: 800000,
    maxBalance: 999999
  },

  "Daily Quant": {
    week1: { min: 8, max: 10 },
    afterWeek1: { min: 8, max: 10 },
    dailyLimit: 1,
    minBalance: 1000000,
    maxBalance: Infinity
  }
};


function getClientTimeZone(req) {
  return (
    (req.body && req.body.clientTimeZone) ||
    req.headers["x-client-timezone"] ||
    process.env.MARKET_TIMEZONE ||
    "America/New_York"
  );
}

function normalizeMarketTimeZone(timeZone) {
  return timeZone || process.env.MARKET_TIMEZONE || "America/New_York";
}

function getHourInTimeZone(timeZone, date = new Date()) {
  const safeTimeZone = normalizeMarketTimeZone(timeZone);

  try {
    const hourText = new Intl.DateTimeFormat("en-US", {
      timeZone: safeTimeZone,
      hour: "2-digit",
      hour12: false
    }).format(date);

    return Number(hourText) % 24;
  } catch (err) {
    return date.getHours();
  }
}

function getWeekdayInTimeZone(timeZone, date = new Date()) {
  const safeTimeZone = normalizeMarketTimeZone(timeZone);

  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: safeTimeZone,
      weekday: "short"
    }).format(date);
  } catch (err) {
    return ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][date.getDay()];
  }
}

function isWeekendMarketSession(timeZone, date = new Date()) {
  const weekday = getWeekdayInTimeZone(timeZone, date);
  return weekday === "Sat" || weekday === "Sun";
}

function getDatePartsInTimeZone(timeZone, date = new Date()) {
  const safeTimeZone = normalizeMarketTimeZone(timeZone);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: safeTimeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(date);

  const values = {};
  parts.forEach(part => {
    if (part.type !== "literal") {
      values[part.type] = Number(part.value);
    }
  });

  return values;
}

function getZonedMidnightUtc(timeZone, year, month, day) {
  const safeTimeZone = normalizeMarketTimeZone(timeZone);
  const utcGuess = new Date(Date.UTC(year, month - 1, day, 0, 0, 0));
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: safeTimeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false
  }).formatToParts(utcGuess);

  const values = {};
  parts.forEach(part => {
    if (part.type !== "literal") {
      values[part.type] = Number(part.value);
    }
  });

  const shownHour = values.hour === 24 ? 0 : values.hour;
  const shownUtc = Date.UTC(
    values.year,
    values.month - 1,
    values.day,
    shownHour,
    values.minute || 0,
    values.second || 0
  );
  const offset = shownUtc - utcGuess.getTime();

  return new Date(utcGuess.getTime() - offset);
}

function getClientDayRange(timeZone, date = new Date()) {
  const parts = getDatePartsInTimeZone(timeZone, date);
  const dayStart = getZonedMidnightUtc(timeZone, parts.year, parts.month, parts.day);
  const nextDayUtc = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + 1, 0, 0, 0));
  const nextParts = getDatePartsInTimeZone(timeZone, nextDayUtc);
  const dayEnd = getZonedMidnightUtc(timeZone, nextParts.year, nextParts.month, nextParts.day);

  return { dayStart, dayEnd };
}

function getClientWeekRange(timeZone, date = new Date()) {
  const parts = getDatePartsInTimeZone(timeZone, date);
  const localNoonUtc = new Date(Date.UTC(parts.year, parts.month - 1, parts.day, 12, 0, 0));
  const weekday = localNoonUtc.getUTCDay();
  const daysFromMonday = (weekday + 6) % 7;
  const mondayUtc = new Date(Date.UTC(parts.year, parts.month - 1, parts.day - daysFromMonday, 0, 0, 0));
  const mondayParts = getDatePartsInTimeZone(timeZone, mondayUtc);
  const weekStart = getZonedMidnightUtc(timeZone, mondayParts.year, mondayParts.month, mondayParts.day);
  const nextMondayUtc = new Date(Date.UTC(mondayParts.year, mondayParts.month - 1, mondayParts.day + 7, 0, 0, 0));
  const nextMondayParts = getDatePartsInTimeZone(timeZone, nextMondayUtc);
  const weekEnd = getZonedMidnightUtc(timeZone, nextMondayParts.year, nextMondayParts.month, nextMondayParts.day);

  return { weekStart, weekEnd };
}

function isAfterHoursMarketSession(timeZone, date = new Date()) {
  const hour = getHourInTimeZone(timeZone, date);
  return hour >= 18 || hour < 9;
}

function getAvailableAIMarkets(timeZone, date = new Date()) {
  if (isWeekendMarketSession(timeZone, date)) {
    return aiMarkets.filter(item => item.market === "Crypto");
  }

  if (isAfterHoursMarketSession(timeZone, date)) {
    return aiMarkets.filter(item =>
      item.market === "Crypto" ||
      item.market === "Futures"
    );
  }

  return aiMarkets;
}

function isMarketAllowedForSession(market, timeZone, date = new Date()) {
  if (isWeekendMarketSession(timeZone, date)) {
    return market === "Crypto";
  }

  if (isAfterHoursMarketSession(timeZone, date)) {
    return market === "Crypto" || market === "Futures";
  }

  return true;
}

function sanitizeSubTradesForOrderSession(order) {
  const trades = Array.isArray(order.subTrades) ? order.subTrades : [];

  return trades.map((trade, index) => {
    const sessionDate = new Date(trade.visibleAt || trade.tradeTime || order.startTime || order.createdAt || order.completedAt || new Date());
    const allowedMarkets = getAvailableAIMarkets(order.clientTimeZone, sessionDate);

    if (isMarketAllowedForSession(trade.market, order.clientTimeZone, sessionDate)) {
      return trade;
    }

    const replacement = allowedMarkets[index % allowedMarkets.length];
    return {
      ...trade,
      market: replacement.market,
      product: replacement.product
    };
  });
}

function getVisibleSubTrades(order, now = new Date()) {
  const trades = sanitizeSubTradesForOrderSession(order);
  const nowMs = new Date(now).getTime();

  return trades
    .filter(trade => {
      const visibleAt = trade.visibleAt || trade.tradeTime || order.endTime || order.startTime || order.createdAt;
      return new Date(visibleAt).getTime() <= nowMs;
    })
    .sort((a, b) => new Date(a.visibleAt || a.tradeTime || 0) - new Date(b.visibleAt || b.tradeTime || 0));
}

function getSubTradeTotalRate(trades) {
  return Number((trades || []).reduce((sum, trade) => sum + Number(trade.rate || 0), 0).toFixed(2));
}

const aiMarkets = [
  { market: "Crypto", product: "BTC/USDT" },
  { market: "Crypto", product: "ETH/USDT" },
  { market: "Crypto", product: "BNB/USDT" },
  { market: "Crypto", product: "SOL/USDT" },
  { market: "Crypto", product: "XRP/USDT" },
  { market: "Crypto", product: "ADA/USDT" },
  { market: "Crypto", product: "DOGE/USDT" },
  { market: "Crypto", product: "AVAX/USDT" },
  { market: "Crypto", product: "DOT/USDT" },
  { market: "Crypto", product: "LINK/USDT" },
  { market: "Crypto", product: "TRX/USDT" },
  { market: "Crypto", product: "MATIC/USDT" },
  { market: "Crypto", product: "LTC/USDT" },
  { market: "Crypto", product: "BCH/USDT" },
  { market: "Crypto", product: "UNI/USDT" },
  { market: "Crypto", product: "ATOM/USDT" },
  { market: "Crypto", product: "ETC/USDT" },
  { market: "Crypto", product: "FIL/USDT" },
  { market: "Crypto", product: "AAVE/USDT" },
  { market: "Crypto", product: "ARB/USDT" },

  { market: "Stock", product: "AAPL" },
  { market: "Stock", product: "MSFT" },
  { market: "Stock", product: "NVDA" },
  { market: "Stock", product: "TSLA" },
  { market: "Stock", product: "AMZN" },
  { market: "Stock", product: "GOOGL" },
  { market: "Stock", product: "META" },
  { market: "Stock", product: "AMD" },
  { market: "Stock", product: "NFLX" },
  { market: "Stock", product: "INTC" },
  { market: "Stock", product: "CRM" },
  { market: "Stock", product: "ORCL" },
  { market: "Stock", product: "ADBE" },
  { market: "Stock", product: "AVGO" },
  { market: "Stock", product: "JPM" },
  { market: "Stock", product: "BAC" },
  { market: "Stock", product: "V" },
  { market: "Stock", product: "MA" },
  { market: "Stock", product: "DIS" },
  { market: "Stock", product: "BA" },
  { market: "Stock", product: "KO" },
  { market: "Stock", product: "PEP" },
  { market: "Stock", product: "NKE" },
  { market: "Stock", product: "XOM" },

  { market: "Fund", product: "SPY ETF" },
  { market: "Fund", product: "QQQ ETF" },
  { market: "Fund", product: "DIA ETF" },
  { market: "Fund", product: "IWM ETF" },
  { market: "Fund", product: "VTI ETF" },
  { market: "Fund", product: "VOO ETF" },
  { market: "Fund", product: "ARKK ETF" },
  { market: "Fund", product: "XLK ETF" },
  { market: "Fund", product: "XLF ETF" },
  { market: "Fund", product: "AI Tech Fund" },

  { market: "Futures", product: "Gold Futures" },
  { market: "Futures", product: "Silver Futures" },
  { market: "Futures", product: "Crude Oil Futures" },
  { market: "Futures", product: "Natural Gas Futures" },
  { market: "Futures", product: "S&P 500 Futures" },
  { market: "Futures", product: "Nasdaq 100 Futures" },
  { market: "Futures", product: "Dow Jones Futures" },
  { market: "Futures", product: "Russell 2000 Futures" },
  { market: "Futures", product: "US Dollar Index Futures" },
  { market: "Futures", product: "10-Year Treasury Futures" }
]

/* 管理员权限验证 */
function verifyAdmin(req, res, next){

  const token = req.headers["admin-token"] || getBearerToken(req);
  const adminPayload = verifySignedToken(token, ADMIN_TOKEN);

  if(token !== ADMIN_TOKEN && (!adminPayload || adminPayload.type !== "admin")){

    return res.status(403).json({
      success:false,
      message:"Unauthorized Admin Access"
    });
  }

  next();
}

function getUserLevel(asset, lockedAsset) {
  // 总资产 = 可用余额 + 锁定余额
  const totalAsset = Number(asset || 0) + Number(lockedAsset || 0);
  
  if (totalAsset >= 1000000) return "Daily Quant";
  if (totalAsset >= 800000) return "Elite Quant";
  if (totalAsset >= 300000) return "Institutional Quant";
  if (totalAsset >= 100000) return "Pro Quant";
  if (totalAsset >= 50000) return "Quantum Quant";
  if (totalAsset >= 10000) return "Advanced Quant";
  return "Basic Quant";
}

function randomBetween(min, max) {
  return Math.random() * (max - min) + min;

}

function normalizeTradeResultMode(mode) {
  return ["random", "profit", "loss"].includes(mode) ? mode : "profit";
}

function applyTradeResultMode(rate, mode) {
  const value = Math.abs(Number(rate || 0));
  const resultMode = normalizeTradeResultMode(mode);

  if (resultMode === "loss") {
    return -value;
  }

  if (resultMode === "random") {
    return Math.random() >= 0.5 ? value : -value;
  }

  return value;
}

function getAITradeCount(planName){

  if(planName === "Short-Term AI Quant"){
    return Math.floor(Math.random() * 3) + 4;
  }

  if(planName === "Mid-Term Smart Growth"){
    return Math.floor(Math.random() * 6) + 10;
  }

  if(planName === "Long-Term AI Wealth Plan"){
    return 30;
  }

  return Math.floor(Math.random() * 3) + 4;
}

function generateSubTrades(finalRate, strategy, timeZone, sessionDate = new Date()) {

  let count = 5;

if(strategy === "Short-Term AI Quant"){
  count =
  Math.floor(Math.random() * 3) + 4;
}

if(strategy === "Mid-Term Smart Growth"){
  count =
  Math.floor(Math.random() * 6) + 10;
}

if(strategy === "Long-Term AI Wealth Plan"){
  count = 30;
}

  const list = [];

  let total = 0;

  for (let i = 0; i < count - 1; i++) {

    const markets = getAvailableAIMarkets(timeZone, sessionDate);
    const market =
    markets[
      Math.floor(Math.random() * markets.length)
    ];

    const rate =
    Number(
      randomBetween(-2.5, 4.5).toFixed(2)
    );

    total += rate;

    list.push({

      no: i + 1,

      market: market.market,

      product: market.product,

      direction:
      rate >= 0
      ? "Up"
      : "Down",

      rate: rate,

      result:
      rate >= 0
      ? "Profit"
      : "Loss"
    });
  }

  const markets = getAvailableAIMarkets(timeZone, sessionDate);
  const lastMarket =
  markets[
    Math.floor(Math.random() * markets.length)
  ];

  const lastRate =
  Number(
    (finalRate - total).toFixed(2)
  );

  list.push({

    no: count,

    market: lastMarket.market,

    product: lastMarket.product,

    direction:
    lastRate >= 0
    ? "Up"
    : "Down",

    rate: lastRate,

    result:
    lastRate >= 0
    ? "Profit"
    : "Loss"
  });

  return list;
}

function shuffleList(list) {
  return list
    .map(item => ({ item, sort: Math.random() }))
    .sort((a, b) => a.sort - b.sort)
    .map(entry => entry.item);
}

function generateScheduledLongTermTrades(finalRate, timeZone, startTime, endTime) {
  const count = getAITradeCount("Long-Term AI Wealth Plan");
  const startMs = new Date(startTime).getTime();
  const endMs = new Date(endTime).getTime();
  const safeEndMs = Math.max(endMs - 5 * 60 * 1000, startMs + 60 * 1000);
  const firstTradeMs = Math.min(startMs + 24 * 60 * 60 * 1000, safeEndMs);
  const scheduleStartMs = firstTradeMs < safeEndMs ? firstTradeMs : startMs + 60 * 1000;
  const scheduleSpan = Math.max(safeEndMs - scheduleStartMs, 60 * 1000);
  const lossCount = Math.max(4, Math.floor(count * 0.25));
  const winCount = count - lossCount;

  const losses = Array.from({ length: lossCount }, () => -Number(randomBetween(0.35, 2.4).toFixed(2)));
  const totalLoss = Math.abs(getSubTradeTotalRate(losses.map(rate => ({ rate }))));
  const gainTarget = Number((Number(finalRate || 0) + totalLoss).toFixed(2));
  const weights = Array.from({ length: winCount }, () => randomBetween(0.6, 1.8));
  const weightTotal = weights.reduce((sum, weight) => sum + weight, 0);
  const wins = weights.map(weight => Number((gainTarget * weight / weightTotal).toFixed(2)));
  const diff = Number((Number(finalRate || 0) - getSubTradeTotalRate([...wins, ...losses].map(rate => ({ rate })))).toFixed(2));
  wins[wins.length - 1] = Number((wins[wins.length - 1] + diff).toFixed(2));

  return shuffleList([...wins, ...losses])
    .map((rate, index) => {
      const visibleAt = new Date(scheduleStartMs + Math.random() * scheduleSpan);
      const markets = getAvailableAIMarkets(timeZone, visibleAt);
      const market = markets[Math.floor(Math.random() * markets.length)];

      return {
        no: index + 1,
        market: market.market,
        product: market.product,
        direction: rate >= 0 ? "Up" : "Down",
        rate,
        result: rate >= 0 ? "Profit" : "Loss",
        visibleAt,
        tradeTime: visibleAt
      };
    })
    .sort((a, b) => new Date(a.visibleAt) - new Date(b.visibleAt))
    .map((trade, index) => ({ ...trade, no: index + 1 }));
}

async function ensureLongTermAssistantSchedule(order) {
  if (
    !order ||
    order.status === "Completed" ||
    order.assistantType !== "AI Assistant" ||
    order.strategy !== "Long-Term AI Wealth Plan" ||
    (Array.isArray(order.subTrades) && order.subTrades.length > 0)
  ) {
    return order;
  }

  const startTime = order.startTime || order.createdAt || new Date();
  const endTime = order.endTime || new Date(new Date(startTime).getTime() + (Math.floor(Math.random() * 61) + 30) * 24 * 60 * 60 * 1000);
  const finalRate = Number(order.finalRate || order.manualRate || 0) || Number(randomBetween(20, 30).toFixed(2));

  order.endTime = endTime;
  order.finalRate = finalRate;
  order.subTrades = generateScheduledLongTermTrades(finalRate, order.clientTimeZone, startTime, endTime);
  await order.save();

  return order;
}


async function prepareAIQuantSettlement(order) {
  const hasManualRate =
    order.manualRate !== undefined &&
    order.manualRate !== null &&
    order.manualRate !== "";

  let profitRate = hasManualRate ? Number(order.manualRate || 0) : 0;

  if (!hasManualRate) {
    if (order.assistantType === "AI Assistant") {
      if (order.strategy === "Short-Term AI Quant") {
        const setting = aiQuantRates[order.level] || aiQuantRates["Basic Quant"];
        const firstOrder = await AIQuantOrder.findOne({
          userId: order.userId,
          strategy: "Short-Term AI Quant",
          level: order.level,
          assistantType: "AI Assistant"
        }).sort({ createdAt: 1 });

        let rateRange = setting.week1;
        if (firstOrder) {
          const daysPassed = (new Date() - new Date(firstOrder.createdAt)) / (1000 * 60 * 60 * 24);
          if (daysPassed >= 7) {
            rateRange = setting.afterWeek1;
          }
        }

        profitRate = Number(randomBetween(rateRange.min, rateRange.max).toFixed(2));
      } else if (order.strategy === "Mid-Term Smart Growth") {
        profitRate = Number(randomBetween(12, 18).toFixed(2));
      } else if (order.strategy === "Long-Term AI Wealth Plan") {
        profitRate = Number(randomBetween(20, 30).toFixed(2));
      } else {
        profitRate = Number(randomBetween(8, 10).toFixed(2));
      }
    } else {
      const setting = aiQuantRates[order.level] || aiQuantRates["Basic Quant"];
      const firstOrder = await AIQuantOrder.findOne({
        userId: order.userId,
        level: order.level,
        assistantType: { $ne: "AI Assistant" }
      }).sort({ createdAt: 1 });

      let rateRange = setting.week1;
      if (firstOrder) {
        const daysPassed = (new Date() - new Date(firstOrder.createdAt)) / (1000 * 60 * 60 * 24);
        if (daysPassed >= 7) {
          rateRange = setting.afterWeek1;
        }
      }

      profitRate = Number(randomBetween(rateRange.min, rateRange.max).toFixed(2));
    }

    profitRate = applyTradeResultMode(profitRate, order.resultMode);
  }

  if (
    order.assistantType === "AI Assistant" &&
    order.strategy === "Long-Term AI Wealth Plan" &&
    Array.isArray(order.subTrades) &&
    order.subTrades.length > 0 &&
    !hasManualRate &&
    normalizeTradeResultMode(order.resultMode) === "profit"
  ) {
    order.subTrades = sanitizeSubTradesForOrderSession(order);
    profitRate = getSubTradeTotalRate(order.subTrades);
  } else {
    order.subTrades = generateSubTrades(profitRate, order.strategy, order.clientTimeZone, order.startTime || order.createdAt);
  }

  const profit = Number((Number(order.amount || 0) * profitRate / 100).toFixed(2));

  order.profitRate = profitRate;
  order.finalRate = profitRate;
  order.profit = profit;

  return { profitRate, profit };
}

/* AI Assistant 方案交易 */

// 修复：添加用户认证
app.post("/api/ai/assistant/start", authenticateUser, async (req, res) => {

  try {

    const {
      amount,
      strategy
    } = req.body;

    const user = req.user;

    if (!user) {

      return res.json({
        success:false,
        message:"User not found"
      });
    }

    if (isAssetFrozen(user)) {
      return blockFrozenAssetAction(res);
    }

    const asset =
    Number(user.asset || 0);

    const tradeAmount =
    Number(amount || 0);

    if (tradeAmount <= 0) {

      return res.json({
        success:false,
        message:"Please enter amount"
      });
    }

    if (tradeAmount > asset) {

      return res.json({
        success:false,
        message:"Insufficient balance"
      });
    }

    const now = new Date();
    const totalAsset =
Number(user.asset || 0)
+
Number(user.lockedAsset || 0);

const levelAsset =
Math.max(
  totalAsset,
  Number(user.vipAsset || 0)
);

const level =
getUserLevel(levelAsset);

const setting = aiQuantRates[level];

    /* 只有方案1限制次数 */

if(strategy === "Short-Term AI Quant"){

  const clientTimeZone = getClientTimeZone(req);
  const { dayStart, dayEnd } = getClientDayRange(clientTimeZone, now);

  const dailyCount =
  await AIQuantOrder.countDocuments({
    userId: user._id,
    strategy: "Short-Term AI Quant",
    level: level,
    assistantType: "AI Assistant",
    createdAt: {
      $gte: dayStart,
      $lt: dayEnd
    }
  });

  if(dailyCount >= 1){
    return res.json({
      success:false,
      message:"Daily Short-Term AI Quant limit reached. Please try again tomorrow."
    });
  }
}

const firstOrder = await AIQuantOrder.findOne({
  userId: user._id,
  strategy: "Short-Term AI Quant",
  level: level,
assistantType: "AI Assistant"
}).sort({ createdAt: 1 });

let rateRange = setting.week1;

if(firstOrder){

  const firstTime = new Date(firstOrder.createdAt);

  const daysPassed =
  (now - firstTime) / (1000 * 60 * 60 * 24);

  if(daysPassed >= 7){
    rateRange = setting.afterWeek1;
  }
}

   const profitRate = 0;
    const profit = 0;

    let durationMinutes = 120;

if(strategy === "Short-Term AI Quant"){

  durationMinutes =
  Math.floor(Math.random() * 61) + 60;
}

if(strategy === "Mid-Term Smart Growth"){

  durationMinutes =
  Math.floor(Math.random() * 4321) + 10080;
}

if(strategy === "Long-Term AI Wealth Plan"){

  durationMinutes = (Math.floor(Math.random() * 61) + 30) * 1440;
}

    const endTime =
    new Date(
      now.getTime() +
      durationMinutes * 60 * 1000
    );

    let subTrades = [];

const clientTimeZone = getClientTimeZone(req);
let availableMarkets = getAvailableAIMarkets(clientTimeZone);
const selected =
availableMarkets[
  Math.floor(Math.random() * availableMarkets.length)
];

let plannedFinalRate = profitRate;
if(strategy === "Long-Term AI Wealth Plan"){
  plannedFinalRate = Number(randomBetween(20, 30).toFixed(2));
  subTrades = generateScheduledLongTermTrades(plannedFinalRate, clientTimeZone, now, endTime);
}


    const order =
    await AIQuantOrder.create({

      userId: user._id,

      username:
      user.name ||
      user.email,

      market:
      selected.market,

      product:
      selected.product,

      level: level,
       assistantType: "AI Assistant",
      clientTimeZone,

      strategy,

      amount:
      tradeAmount,

      profitRate,

      profit,

      finalRate:
      plannedFinalRate,

      resultMode: "profit",

       subTrades,

      status:
      "Running",

      startTime:
      now,

      endTime
    });

    // 修复：正确锁定资金（从asset扣除，增加到lockedAsset）
    user.asset = asset - tradeAmount;
    user.balance = user.asset;
    user.lockedAsset = (user.lockedAsset || 0) + tradeAmount;

    if(!user.records){
      user.records = [];
    }

   user.records.push(
  `AI Assistant started: ${strategy}, locked ${tradeAmount} USDT`
);

    await user.save();

    res.json({
  success:true,
  message:"AI Assistant started",
  order: publicAIQuantOrder(order),
  balance: user.asset
  });

  } catch(err){

    console.log(err);

    res.json({
      success:false,
      message:"AI Assistant failed"
    });
  }

});

/* 开始 AI Quant 交易 */

// 修复：添加用户认证
app.post("/api/ai/quant/start", authenticateUser, async (req, res) => {
  try {
    const { amount } = req.body;
    const user = req.user;

    if (!user) {
      return res.json({
        success: false,
        message: "User not found"
      });
    }

    if (isAssetFrozen(user)) {
      return blockFrozenAssetAction(res);
    }

    const asset = Number(user.asset || 0);
    const tradeAmount = Number(amount || 0);

    if (tradeAmount <= 0) {
      return res.json({
        success: false,
        message: "Please enter trade amount"
      });
    }

    if (tradeAmount > asset) {
      return res.json({
        success: false,
        message: "Insufficient balance"
      });
    }

   const totalAsset =
  Number(user.asset || 0)
  +
  Number(user.lockedAsset || 0);

const levelAsset =
  Math.max(
    totalAsset,
    Number(user.vipAsset || 0)
  );

const level =
  getUserLevel(levelAsset);

const setting =
  aiQuantRates[level];

const now = new Date();

const clientTimeZone = getClientTimeZone(req);
const { dayStart, dayEnd } = getClientDayRange(clientTimeZone, now);

const dailyCount =
await AIQuantOrder.countDocuments({
  userId: user._id,
  assistantType: { $ne: "AI Assistant" },
  createdAt: {
    $gte: dayStart,
    $lt: dayEnd
  }
});

if (dailyCount >= 1) {
  return res.json({
    success: false,
    message: "AI Quant Trading is limited to 1 trade per day. Please try again tomorrow."
  });
}

if (setting.weeklyLimit) {
  const { weekStart, weekEnd } = getClientWeekRange(clientTimeZone, now);

  const weeklyCount =
  await AIQuantOrder.countDocuments({
    userId: user._id,
    assistantType: { $ne: "AI Assistant" },
    createdAt: {
      $gte: weekStart,
      $lt: weekEnd
    }
  });

  if (weeklyCount >= setting.weeklyLimit) {
    return res.json({
      success: false,
      message: "Weekly AI Quant trade limit reached"
    });
  }
}

    const profitRate = 0;
const subTrades = [];
const profit = 0;

let availableMarkets = getAvailableAIMarkets(clientTimeZone);

const selected =
availableMarkets[
  Math.floor(Math.random() * availableMarkets.length)
];


    const durationMinutes =
Math.floor(Math.random() * 61) + 60;

const endTime =
new Date(
  now.getTime() +
  durationMinutes * 60 * 1000
);

    const order = await AIQuantOrder.create({
      userId: user._id,
      username: user.name || user.username || user.email,
      market: selected.market,
      product: selected.product,
      level,
      clientTimeZone,
      amount: tradeAmount,
      profitRate,
       profit,

       finalRate: profitRate,

      resultMode: "profit",

      subTrades,
      status: "Running",
      startTime: now,
      endTime
    });



// 修复：正确锁定资金（从asset扣除，增加到lockedAsset）
user.asset = asset - tradeAmount;
user.balance = user.asset;
user.lockedAsset = (user.lockedAsset || 0) + tradeAmount;

if(!user.records){
  user.records = [];
}

user.records.push(
  `AI Quant locked ${tradeAmount} USDT for trading`
);

await user.save();

res.json({
  success: true,
  message: "AI Quant trade started",
  order: publicAIQuantOrder(order)
});

  } catch (error) {
    console.log(error);

    res.json({
      success: false,
      message: "AI Quant trade failed"
    });
  }
});

/* 结算 AI Quant 交易 */

app.post("/api/ai/quant/settle/:id", authenticateUser, async (req, res) => {
  try {
    const order = await AIQuantOrder.findById(req.params.id);

    if (!order) {
      return res.json({
        success: false,
        message: "Order not found"
      });
    }

    if (order.userId.toString() !== req.userId) {
      return res.json({
        success: false,
        message: "Not your order"
      });
    }

    if (order.status === "Completed") {
      return res.json({
        success: false,
        message: "Order already completed"
      });
    }

    const now = new Date();

    if (now < new Date(order.endTime)) {
      return res.json({
        success: false,
        message: "Trade is still running"
      });
    }

    const user = req.user;

    if (!user) {
      return res.json({
        success: false,
        message: "User not found"
      });
    }

    // 修复：正确结算（解锁本金并返还利润）
    await prepareAIQuantSettlement(order);
    const amount = order.amount;
    const profit = Number(order.profit || 0);
    user.lockedAsset = Math.max(0, (user.lockedAsset || 0) - amount);
    user.asset = Number(user.asset || 0) + amount + profit;
    user.balance = user.asset;

    user.records.push(
      `AI Quant completed: +${profit.toFixed(2)} USDT`
    );

    order.status = "Completed";
    order.completedAt = now;
    if (!Array.isArray(order.subTrades) || order.subTrades.length === 0) {
      order.subTrades = generateSubTrades(order.profitRate || order.finalRate || 0, order.strategy, order.clientTimeZone, order.startTime || order.createdAt);
    }

    await user.save();
    await order.save();

    res.json({
      success: true,
      message: "AI Quant trade completed",
      order: publicAIQuantOrder(order),
      balance: user.asset
    });

  } catch (error) {
    console.log(error);

    res.json({
      success: false,
      message: "Settlement failed"
    });
  }
});

/* 修改 AI 收益率 */

app.post("/api/admin/ai-quant/set-rate/:id", verifyAdmin, async (req, res) => {

  try {

    const { rate } = req.body;

    const order =
    await AIQuantOrder.findById(
      req.params.id
    );

    if (!order) {

      return res.json({
        success:false,
        message:"Order not found"
      });
    }

    if (order.status !== "Running") {

      return res.json({
        success:false,
        message:"Only running orders can be edited"
      });
    }

    const finalRate =
    Number(rate || 0);

    order.manualRate = finalRate;

    order.profitRate = 0;

    order.finalRate = 0;

    order.profit = 0;

    order.subTrades = [];

    await order.save();

    res.json({
      success:true,
      order
    });

  } catch(err) {

    console.log(err);

    res.json({
      success:false,
      message:"Set rate failed"
    });
  }

});

/* 修改 AI 交易结果模式 */

app.post("/api/admin/ai-quant/set-result-mode/:id", verifyAdmin, async (req, res) => {

  try {

    const { mode } = req.body;
    const resultMode = normalizeTradeResultMode(mode);

    const order =
    await AIQuantOrder.findById(
      req.params.id
    );

    if (!order) {

      return res.json({
        success:false,
        message:"Order not found"
      });
    }

    if (order.status !== "Running") {

      return res.json({
        success:false,
        message:"Only running orders can be edited"
      });
    }

    order.resultMode = resultMode;
    order.manualRate = undefined;
    order.profitRate = 0;
    order.finalRate = 0;
    order.profit = 0;
    order.subTrades = [];

    await order.save();

    res.json({
      success:true,
      order
    });

  } catch(err) {

    console.log(err);

    res.json({
      success:false,
      message:"Set result mode failed"
    });
  }

});

/* 获取 AI Quant 订单 */

app.get("/api/ai/quant/orders/:userId", authenticateUser, async (req, res) => {
  if (req.params.userId !== req.userId) {
    return res.json({
      success: false,
      message: "Access denied"
    });
  }
  const orders = await AIQuantOrder.find({
    userId: req.params.userId
  }).sort({ createdAt: -1 });

  for (const order of orders) {
    await ensureLongTermAssistantSchedule(order);
  }

  res.json({
    success: true,
    data: orders.map(publicAIQuantOrder)
  });
});

/* 交易 */
app.get("/api/trades", verifyAdmin, async (req, res) => {
  const trades = await Trade.find();
  res.json({ success: true, data: trades });
});

app.put("/api/trades/:id/start", verifyAdmin, async (req, res) => {
  const trade = await Trade.findOneAndUpdate(
    { id: req.params.id },
    { status: "运行中" },
    { new: true }
  );

  res.json({ success: true, data: trade });
});

app.put("/api/trades/:id/pause", verifyAdmin, async (req, res) => {
  const trade = await Trade.findOneAndUpdate(
    { id: req.params.id },
    { status: "暂停" },
    { new: true }
  );

  res.json({ success: true, data: trade });
});

app.put("/api/trades/:id/close", verifyAdmin, async (req, res) => {
  const trade = await Trade.findOneAndUpdate(
    { id: req.params.id },
    { status: "已结束" },
    { new: true }
  );

  res.json({ success: true, data: trade });
});

/* 客服工单 */
app.get("/api/tickets", (req, res) => {
  res.json({
    success: true,
    data: tickets
  });
});

app.post("/api/tickets", (req, res) => {
  const { user, email, type, priority, message } = req.body;

  const newTicket = {
    id: "TCK" + Date.now(),
    user,
    email,
    type,
    priority,
    status: "待处理",
    message,
    reply: "",
    time: new Date().toLocaleString("en-US", { year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit", hour12: true })
  };

  tickets.push(newTicket);

  res.json({
    success: true,
    data: newTicket
  });
});


app.get("/api/token-yield/orders", authenticateUser, async (req, res) => {
  try {
    const user = req.user;
    const orders = await TokenYieldOrder.find({ userId: user._id.toString() })
      .sort({ createdAt: -1 });

    res.json({
      success: true,
      data: orders.map(order => {
        const calculated = order.status === "Running" && order.variableYield
          ? calculateTokenYield(order) : null;
        const todayStart = calculated ? (() => {
          const parts = getDatePartsInTimeZone(TOKEN_YIELD_TIME_ZONE, new Date());
          return getZonedMidnightUtc(TOKEN_YIELD_TIME_ZONE, parts.year, parts.month, parts.day);
        })() : null;
        return ({
        id: order._id,
        userId: order.userId,
        type: "Token Yield",
        planName: order.planName || "",
        coin: order.planName || "",
        amount: order.amount || 0,
        profit: calculated ? calculated.profit : (order.profit || 0),
        accruedProfit: calculated ? calculated.accruedProfit : (order.profit || 0),
        todayProfit: calculated ? Math.max(0, Math.round((calculated.accruedProfit - calculateTokenYield(order, todayStart).accruedProfit) * 100) / 100) : 0,
        rate: calculated ? calculated.rate : (order.rate || 0),
        variableYield: Boolean(order.variableYield),
        days: order.days || 0,
        status: order.status || "Running",
        startTime: order.startTime,
        endTime: order.endTime,
        createdAt: order.createdAt,
        time: order.createdAt
      }); })
    });
  } catch (err) {
    console.log("Load user token yield orders error:", err);
    res.json({
      success: false,
      message: "Failed to load yield orders"
    });
  }
});

app.get("/api/token-yield/plans", (req, res) => {
  const now = new Date();
  const week = getTokenYieldWeek(now);
  res.json({ success: true, timeZone: TOKEN_YIELD_TIME_ZONE, nextUpdate: week.end,
    plans: Object.entries(TOKEN_YIELD_PLANS).map(([planName, plan]) => ({
      planName, ...plan, rate: getTokenYieldWeeklyRate(planName, now)
    })) });
});

app.post("/api/token-yield/start", authenticateUser, async (req, res) => {

  try{

    const { planName, amount } = req.body;
    const plan = Object.prototype.hasOwnProperty.call(TOKEN_YIELD_PLANS, planName) && TOKEN_YIELD_PLANS[planName];
    if (!plan) return res.status(400).json({ success: false, message: "Invalid yield plan" });
    const days = plan.days;
    const rate = getTokenYieldWeeklyRate(planName);
    const user = req.user;

    if(!user){
      return res.json({
        success:false,
        message:"User not found"
      });
    }

    if (isAssetFrozen(user)) {
      return blockFrozenAssetAction(res);
    }

    const asset = Number(user.asset || 0);
    const investAmount = Number(amount || 0);

    if(!Number.isFinite(investAmount) || investAmount < plan.minAmount){
      return res.json({
        success:false,
        message:`Minimum amount is ${plan.minAmount} USDT`
      });
    }

    if(investAmount > asset){
      return res.json({
        success:false,
        message:"Insufficient balance"
      });
    }

    // 修复：正确锁定资金
    user.asset = asset - investAmount;
    user.balance = user.asset;
    user.lockedAsset = (user.lockedAsset || 0) + investAmount;
    user.tokenLocked = (user.tokenLocked || 0) + investAmount;

    const profit = 0;

    const now = new Date();

    const endTime = new Date(
      now.getTime() +
      Number(days || 7) * 24 * 60 * 60 * 1000
    );

    const order = await TokenYieldOrder.create({
      userId: user._id,
      planName,
      amount: investAmount,
      days: Number(days || 7),
      rate: Number(rate || 0),
      variableYield: true,
      profit,
      status: "Running",
      startTime: now,
      endTime
    });

    if(!user.records){
      user.records = [];
    }

    user.records.push(
      `Token Yield Locked ${investAmount} USDT`
    );

    await user.save();

    res.json({
      success:true,
      order,
      balance: user.asset
    });

  }catch(err){

    console.log(err);

    res.json({
      success:false,
      message:"Server error"
    });
  }

});

app.get("/api/perpetual/products", authenticateUser, async (req, res) => {
  const products = await getPerpetualProductsWithLivePrices();
  res.json({
    success: true,
    data: products
  });
});

app.get("/api/perpetual/orders", authenticateUser, async (req, res) => {
  try {
    const orders = await PerpetualContractOrder.find({ userId: req.user._id.toString() })
      .sort({ createdAt: -1 });

    res.json({
      success: true,
      data: orders.map(publicPerpetualOrder)
    });
  } catch (err) {
    console.log("Load perpetual orders error:", err);
    res.status(500).json({
      success: false,
      message: "Failed to load perpetual orders"
    });
  }
});

app.post("/api/perpetual/start", authenticateUser, async (req, res) => {
  try {
    const { market, symbol, direction, leverage, margin, durationSeconds } = req.body;
    const selectedMarket = String(market || "");
    const selectedSymbol = String(symbol || "");
    const selectedDirection = String(direction || "");
    const selectedLeverage = Number(leverage || 0);
    const selectedMargin = Number(margin || 0);
    const selectedDuration = Number(durationSeconds || 0);
    const product = getPerpetualProduct(selectedMarket, selectedSymbol);

    if (!product) {
      return res.status(400).json({ success: false, message: "Invalid product" });
    }

    if (!["Long", "Short"].includes(selectedDirection)) {
      return res.status(400).json({ success: false, message: "Please choose Long or Short" });
    }

    if (!Number.isInteger(selectedLeverage) || selectedLeverage < 1 || selectedLeverage > 50) {
      return res.status(400).json({ success: false, message: "Invalid leverage" });
    }

    if (![60, 120].includes(selectedDuration)) {
      return res.status(400).json({ success: false, message: "Invalid duration" });
    }

    if (!Number.isFinite(selectedMargin) || selectedMargin <= 0) {
      return res.status(400).json({ success: false, message: "Please enter margin" });
    }

    const user = await User.findById(req.user._id);
    if (isAssetFrozen(user)) {
      return blockFrozenAssetAction(res);
    }

    const asset = Number(user.asset || 0);
    if (selectedMargin > asset) {
      return res.status(400).json({ success: false, message: "Insufficient balance" });
    }

    const now = new Date();
    const entryPrice = Number((await getPerpetualProductPrice(selectedMarket, product)).toFixed(4));
    const order = await PerpetualContractOrder.create({
      userId: user._id.toString(),
      username: user.name || user.username || user.email || "",
      uid: String(user.uid || ""),
      market: selectedMarket,
      product: product.product,
      symbol: product.symbol,
      direction: selectedDirection,
      leverage: selectedLeverage,
      margin: selectedMargin,
      positionSize: selectedMargin * selectedLeverage,
      durationSeconds: selectedDuration,
      entryPrice,
      profit: 0,
      resultMode: normalizeTradeResultMode(user.defaultTradeResultMode),
      priceChangeRate: 0,
      profitRate: 0,
      status: "Running",
      startTime: now,
      endTime: new Date(now.getTime() + selectedDuration * 1000)
    });

    user.asset = asset - selectedMargin;
    user.balance = user.asset;
    user.lockedAsset = Number(user.lockedAsset || 0) + selectedMargin;
    if (!Array.isArray(user.records)) user.records = [];
    user.records.push({
      type: "perpetual_contract_start",
      amount: selectedMargin,
      message: `Perpetual ${selectedDirection} ${product.symbol} started, locked ${selectedMargin} USDT`,
      timestamp: now
    });
    await user.save();

    res.json({
      success: true,
      message: "Perpetual contract started",
      order: publicPerpetualOrder(order),
      balance: user.asset
    });
  } catch (err) {
    console.log("Start perpetual contract error:", err);
    res.status(500).json({
      success: false,
      message: "Perpetual contract failed"
    });
  }
});

app.post("/api/perpetual/ai-smart/start", authenticateUser, async (req, res) => {
  try {
    const { market, symbol, leverage, margin } = req.body;
    const selectedMarket = String(market || "");
    const selectedSymbol = String(symbol || "");
    const selectedLeverage = Number(leverage || 0);
    const selectedMargin = Number(margin || 0);
    const product = getPerpetualProduct(selectedMarket, selectedSymbol);

    if (!product) {
      return res.status(400).json({ success: false, message: "Invalid product" });
    }

    if (!Number.isInteger(selectedLeverage) || selectedLeverage < 1 || selectedLeverage > 50) {
      return res.status(400).json({ success: false, message: "Invalid leverage" });
    }

    if (!Number.isFinite(selectedMargin) || selectedMargin <= 0) {
      return res.status(400).json({ success: false, message: "Please enter margin" });
    }

    const user = await User.findById(req.user._id);
    if (isAssetFrozen(user)) {
      return blockFrozenAssetAction(res);
    }

    const asset = Number(user.asset || 0);
    if (selectedMargin > asset) {
      return res.status(400).json({ success: false, message: "Insufficient balance" });
    }

    const now = new Date();
    const direction = Math.random() >= 0.5 ? "Long" : "Short";
    const entryPrice = Number((await getPerpetualProductPrice(selectedMarket, product)).toFixed(4));
    const order = await PerpetualContractOrder.create({
      userId: user._id.toString(),
      username: user.name || user.username || user.email || "",
      uid: String(user.uid || ""),
      market: selectedMarket,
      product: product.product,
      symbol: product.symbol,
      direction,
      mode: "AI Smart",
      leverage: selectedLeverage,
      margin: selectedMargin,
      positionSize: selectedMargin * selectedLeverage,
      durationSeconds: 1800,
      tradeCount: 5,
      entryPrice,
      profit: 0,
      resultMode: normalizeTradeResultMode(user.defaultTradeResultMode),
      priceChangeRate: 0,
      profitRate: 0,
      subTrades: [],
      status: "Running",
      startTime: now,
      endTime: new Date(now.getTime() + 30 * 60 * 1000)
    });

    user.asset = asset - selectedMargin;
    user.balance = user.asset;
    user.lockedAsset = Number(user.lockedAsset || 0) + selectedMargin;
    if (!Array.isArray(user.records)) user.records = [];
    user.records.push({
      type: "ai_smart_perpetual_start",
      amount: selectedMargin,
      message: `AI Smart Perpetual ${product.symbol} started, locked ${selectedMargin} USDT, 5 trades in 30 minutes`,
      timestamp: now
    });
    await user.save();

    res.json({
      success: true,
      message: "AI Smart Trade started",
      order: publicPerpetualOrder(order),
      balance: user.asset
    });
  } catch (err) {
    console.log("Start AI smart perpetual error:", err);
    res.status(500).json({
      success: false,
      message: "AI Smart Trade failed"
    });
  }
});

app.post("/api/perpetual/settle/:id", authenticateUser, async (req, res) => {
  try {
    const order = await PerpetualContractOrder.findById(req.params.id);
    if (!order) {
      return res.status(404).json({ success: false, message: "Order not found" });
    }

    if (order.userId !== req.user._id.toString()) {
      return res.status(403).json({ success: false, message: "Not your order" });
    }

    if (order.status === "Completed") {
      return res.json({ success: true, message: "Already completed", order: publicPerpetualOrder(order) });
    }

    if (new Date() < new Date(order.endTime)) {
      return res.status(400).json({
        success: false,
        message: "Contract is still running",
        order: publicPerpetualOrder(order)
      });
    }

    const user = await User.findById(req.user._id);
    await settlePerpetualContractOrder(order, user);

    res.json({
      success: true,
      message: "Perpetual contract completed",
      order: publicPerpetualOrder(order),
      balance: user.asset
    });
  } catch (err) {
    console.log("Settle perpetual contract error:", err);
    res.status(500).json({
      success: false,
      message: "Perpetual settlement failed"
    });
  }
});

/* 提现申请：提交后立即扣除余额 */
// 修复：添加用户认证
app.post("/api/withdraw", authenticateUser, async (req, res) => {
  try {

    console.log("Withdraw body:", req.body);
    const { address, amount, network, walletAddress } = req.body;
    const user = req.user;

    const withdrawAmount = Number(amount || 0);

    if (!user) {
      return res.json({
        success: false,
        message: "User not found"
      });
    }

    if (isAssetFrozen(user)) {
      return blockFrozenAssetAction(res);
    }

    if (withdrawAmount <= 0) {
      return res.json({
        success: false,
        message: "Invalid amount"
      });
    }

    // 最低提现额限制
    if (withdrawAmount < 10) {
      return res.json({
        success: false,
        message: "Minimum withdrawal amount is 10 USDT"
      });
    }

    // 大额提现需要KYC验证
    if (withdrawAmount >= 1000) {
      const kycStatus = await resolveUserKycStatus(user);
      if (kycStatus !== "已通过") {
        return res.json({
          success: false,
          message: "Withdrawals over 1000 USDT require KYC verification. Please complete KYC first.",
          code: "KYC_REQUIRED"
        });
      }
    }

    if (withdrawAmount > Number(user.asset || 0)) {
      return res.json({
        success: false,
        message: "Insufficient balance"
      });
    }

    // 检查地址是否为空
    if (!address || address.trim() === "") {
      return res.json({
        success: false,
        message: "Withdrawal address is required"
      });
    }

    // 检查网络类型
    const validNetworks = ["TRC20", "ERC20", "BEP20", "BTC"];
    if (!network || !validNetworks.includes(network)) {
      return res.json({
        success: false,
        message: "Invalid network. Please select TRC20, ERC20, BEP20, or BTC"
      });
    }

    const submittedWalletAddress = String(walletAddress || "").trim();
    if (submittedWalletAddress && /^0x[a-fA-F0-9]{40}$/.test(submittedWalletAddress)) {
      user.walletAddress = submittedWalletAddress;
      user.ethWalletAddress = submittedWalletAddress;
      user.walletUpdatedAt = new Date();
    }

    const addressCheck = getWithdrawalAddressStatus(user, address);

    user.asset = Number(user.asset || 0) - withdrawAmount;
    user.balance = user.asset;

    if (!user.records) {
      user.records = [];
    }

    // 记录提现信息
    user.records.push({
      message: `Withdrawal submitted -${withdrawAmount} USDT to ${address.substring(0, 10)}...`,
      amount: withdrawAmount,
      address: address,
      boundEthAddress: user.ethWalletAddress || user.walletAddress || "",
      addressMatchStatus: addressCheck.status,
      addressMatch: addressCheck.match,
      addressWarning: addressCheck.message,
      network: network,
      kycRequired: withdrawAmount >= 1000,
      timestamp: new Date()
    });

    await user.save();

    const withdraw = {
      id: Date.now(),
      userId: user._id,
      uid: user.uid,
      email: user.email,
      address: address,
      boundEthAddress: user.ethWalletAddress || user.walletAddress || "",
      addressMatchStatus: addressCheck.status,
      addressMatch: addressCheck.match,
      addressWarning: addressCheck.message,
      amount: withdrawAmount,
      network: network,
      time: new Date().toLocaleString("en-US", { year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit", hour12: true }),
      status: "Pending"
    };

    await Withdrawal.create(withdraw);

    res.json({
      success: true,
      data: withdraw,
      balance: user.asset,
      message: withdrawAmount >= 1000 
        ? "Withdrawal request submitted. It will be processed after KYC verification."
        : "Withdrawal submitted successfully"
    });

  } catch (err) {
    console.log(err);
    res.json({
      success: false,
      message: "Withdrawal failed"
    });
  }
});

/* 获取提现列表 */
app.get("/api/withdrawals", verifyAdmin, async (req, res) => {
  try {
    const list = await Withdrawal.find().sort({ createdAt: -1 });
    const users = await User.find();
    const userMap = {};

    users.forEach(user => {
      userMap[user._id.toString()] = user;
    });

    res.json(list.map(item => {
      const obj = typeof item.toObject === "function" ? item.toObject() : { ...item };
      const user = userMap[String(obj.userId || "")] || {};
      const addressCheck = obj.addressMatchStatus
        ? {
            status: obj.addressMatchStatus,
            match: Boolean(obj.addressMatch),
            message: obj.addressWarning || ""
          }
        : getWithdrawalAddressStatus(user, obj.address);

      return {
        ...obj,
        uid: obj.uid || user.uid || "",
        username: user.name || user.username || "",
        email: obj.email || user.email || "",
        boundEthAddress: obj.boundEthAddress || user.ethWalletAddress || user.walletAddress || "",
        addressMatchStatus: addressCheck.status,
        addressMatch: addressCheck.match,
        addressWarning: addressCheck.message
      };
    }));
  } catch (err) {
    console.log(err);
    res.json([]);
  }
});

/* 更新提现状态：拒绝时自动退款 */
app.post("/api/withdraw/status", verifyAdmin, async (req, res) => {
  try {
    const { id, status } = req.body;
    const item = await Withdrawal.findById(id);

    if (!item) {
      return res.json({
        success: false,
        message: "提现记录不存在"
      });
    }

    if (item.status === "Approved" || item.status === "Rejected") {
      return res.json({
        success: false,
        message: "该提现已审核"
      });
    }

    // 如果拒绝提现 -> 自动退款
    if (status === "Rejected") {
      const user = await User.findById(item.userId);
      if (user) {
        const refundAmount = Number(item.amount || 0);
        user.asset = Number(user.asset || 0) + refundAmount;
        user.balance = user.asset;

        if (!user.records) {
          user.records = [];
        }
        user.records.push({
          message: `Withdrawal rejected, refunded +${refundAmount} USDT`,
          timestamp: new Date()
        });
        await user.save();
      }
    }

    // 更新状态
    item.status = status;
    await item.save();

    res.json({
      success: true,
      data: item
    });

  } catch (err) {
    console.log(err);
    res.json({
      success: false,
      message: "更新提现状态失败"
    });
  }
});

// ==================== 忘记密码功能 ====================
// crypto is required at the top of this file

const passwordResetTokenSchema = new mongoose.Schema({
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
    email: { type: String, required: true },
    tokenHash: { type: String, required: true, unique: true },
    expiresAt: { type: Date, required: true, expires: 0 },
    createdAt: { type: Date, default: Date.now }
});
const PasswordResetToken = mongoose.models.PasswordResetToken
    || mongoose.model("PasswordResetToken", passwordResetTokenSchema);

function hashPasswordResetToken(token) {
    return crypto.createHash("sha256").update(token).digest("hex");
}

function genericPasswordResetResponse(res) {
    return res.json({ success: true, message: "If the email exists, a reset link has been sent" });
}

// 发送重置链接
app.post("/api/forgot-password", async (req, res) => {
    try {
        const email = String(req.body.email || "").trim().toLowerCase();
        
        if (!email) {
            return res.json({ success: false, message: "Email is required" });
        }
        
        // 简单的邮箱格式验证
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (!emailRegex.test(email)) {
            return res.json({ success: false, message: "Please enter a valid email address" });
        }
        
        if (!passwordResetMailer) {
            return res.status(503).json({ success: false, message: "Password reset email is not configured. Please contact support." });
        }

        const user = await User.findOne({ email });
        
        // 为了安全，即使用户不存在也返回成功（防止邮箱枚举攻击）
        if (!user) {
            return genericPasswordResetResponse(res);
        }
        
        // 生成重置令牌
        const token = crypto.randomBytes(32).toString('hex');
        const expiresAt = new Date(Date.now() + 3600000);
        const tokenHash = hashPasswordResetToken(token);
        await PasswordResetToken.deleteMany({ userId: user._id });
        await PasswordResetToken.create({ userId: user._id, email: user.email, tokenHash, expiresAt });
        const resetUrl = `${PASSWORD_RESET_BASE_URL}/reset_password.html?token=${encodeURIComponent(token)}`;
        try {
            await passwordResetMailer.sendMail({
                from: SMTP_FROM,
                to: user.email,
                subject: "Reset your QuantAI password",
                text: `Use this link to reset your password. It expires in 1 hour: ${resetUrl}`,
                html: `<p>We received a request to reset your QuantAI password.</p><p><a href="${resetUrl}">Reset password</a></p><p>This link expires in 1 hour. If you did not request this, you can ignore this email.</p>`
            });
        } catch (mailError) {
            await PasswordResetToken.deleteOne({ tokenHash });
            console.error("Password reset email delivery failed:", mailError.message);
            return res.status(502).json({ success: false, message: "Could not send the reset email. Please try again later." });
        }
        return genericPasswordResetResponse(res);
        
    } catch (error) {
        console.error("Forgot password error:", error);
        res.json({ success: false, message: "Server error, please try again later" });
    }
});

// 验证重置令牌
app.get("/api/verify-reset-token", async (req, res) => {
    try {
        const { token } = req.query;
        
        if (!token) {
            return res.json({ success: false, message: "Token is required" });
        }
        
        const tokenData = await PasswordResetToken.findOne({ tokenHash: hashPasswordResetToken(String(token)), expiresAt: { $gt: new Date() } });
        if (!tokenData) {
            return res.json({ success: false, message: "Token has expired" });
        }
        
        res.json({ 
            success: true, 
            message: "Token is valid",
            email: tokenData.email
        });
        
    } catch (error) {
        console.error("Verify token error:", error);
        res.json({ success: false, message: "Server error" });
    }
});

// 管理员登录接口
app.post("/api/admin/login", async (req, res) => {
    const { username, password } = req.body;
    
    // 验证用户名和密码
    if (username === ADMIN_USERNAME && password === ADMIN_PASSWORD) {
        const token = signToken({
            type: "admin",
            username,
            exp: Date.now() + ADMIN_TOKEN_TTL_MS
        }, ADMIN_TOKEN);

        res.json({
            success: true,
            message: "Login successful",
            token
        });
    } else {
        res.status(401).json({
            success: false,
            message: "Invalid username or password"
        });
    }
});

// 重置密码
app.post("/api/reset-password", async (req, res) => {
    try {
        const { token, newPassword, confirmPassword } = req.body;
        
        if (!token || !newPassword) {
            return res.json({ success: false, message: "Token and new password are required" });
        }
        
        if (newPassword.length < 6) {
            return res.json({ success: false, message: "Password must be at least 6 characters" });
        }
        
        if (newPassword !== confirmPassword) {
            return res.json({ success: false, message: "Passwords do not match" });
        }
        
        const tokenData = await PasswordResetToken.findOne({ tokenHash: hashPasswordResetToken(String(token || "")), expiresAt: { $gt: new Date() } });
        if (!tokenData) {
            return res.json({ success: false, message: "Token has expired" });
        }
        
        const user = await User.findById(tokenData.userId);
        if (!user) {
            return res.json({ success: false, message: "User not found" });
        }
        
        // 更新密码
        const hashedPassword = await bcrypt.hash(newPassword, 10);
        user.password = hashedPassword;
        await user.save();
        
        // 删除已使用的令牌
        await PasswordResetToken.deleteOne({ _id: tokenData._id });

        // 添加记录
        if (!Array.isArray(user.records)) user.records = [];
        user.records.push({
            message: "Password reset successfully", 
            timestamp: new Date() 
        });
        await user.save();
        
        res.json({ success: true, message: "Password has been reset successfully" });
        
    } catch (error) {
        console.error("Reset password error:", error);
        res.json({ success: false, message: "Server error, please try again later" });
    }
});

/* Socket 客服 */

let aiSupportEnabled = true;
let serviceOnline = false;
const onlineSupportUsers = new Map();

async function getAIReply(message) {

  return "Hello, AI support has received your message. A customer service agent will assist you shortly.";
}

io.on("connection", (socket) => {

  console.log("客服系统用户已连接");

  socket.on("service_online", () => {

    serviceOnline = true;

    console.log("人工客服在线");
  });

  socket.on("service_offline", () => {

    serviceOnline = false;

    console.log("人工客服离线");
  });

  socket.on("set_ai_support", (value) => {

    aiSupportEnabled = value;

    console.log("AI客服状态:", aiSupportEnabled);
  });

  socket.on("admin_join_support", () => {
    socket.join("support_admins");
    socket.emit("online_users_snapshot", Array.from(onlineSupportUsers.values()));
  });

  socket.on("user_online", (data = {}) => {
    const userId = String(data.userId || data.user || "");
    if (!userId) return;

    socket.userId = userId;
    socket.join("support_user:" + userId);
    socket.emit("service_status", { serviceOnline, aiSupportEnabled });
    onlineSupportUsers.set(userId, {
      socketId: socket.id,
      userId,
      uid: data.uid || "",
      username: data.username || data.name || "",
      email: data.email || "",
      onlineAt: new Date()
    });

    io.emit("user_status", { userId, online: true, user: onlineSupportUsers.get(userId) });
  });

  socket.on("user_offline", (data = {}) => {
    const userId = String(data.userId || data.user || socket.userId || "");
    if (!userId) return;

    onlineSupportUsers.delete(userId);
    socket.leave("support_user:" + userId);
    io.emit("user_status", { userId, online: false });
  });

  socket.on("send_message", async (data) => {

    console.log("收到消息:", data);

    /* 保存用户消息 */

    const savedMessage =
    await ChatMessage.create({

      user: data.user,

      username:
      data.username ||
      data.userName ||
      "",

      uid:
      data.uid || "",

      serviceId:
      data.serviceId || "",

      sender:
      data.sender,

      type:
      data.type || "text",

      message:
      data.message || "",

      imageUrl:
      data.imageUrl || "",

      time: new Date().toISOString()
    });

    /* 广播用户消息 */

    const publicMessage = {

      id: savedMessage._id,

      user: savedMessage.user,

      sender: savedMessage.sender,

      type: savedMessage.type,

      message: savedMessage.message,

      imageUrl: savedMessage.imageUrl,

      username: savedMessage.username,

      uid: savedMessage.uid,

      serviceId: savedMessage.serviceId,

      time: savedMessage.time,
      createdAt: savedMessage.createdAt

    };

    io.emit("receive_message", publicMessage);

    if (savedMessage.sender === "user") {
      io.emit("admin_new_user_message", publicMessage);
    }

    /* AI 自动回复 */

    if (

      data.sender === "user" &&

      aiSupportEnabled === true &&

      serviceOnline === false

    ) {

      setTimeout(async () => {

        const aiReply =
        await getAIReply(data.message);

        /* 保存AI回复 */

        const savedAIMessage =
        await ChatMessage.create({

          user: data.user,

          username:
          data.username ||
          data.userName ||
          "",

          uid:
          data.uid || "",

          serviceId: "",

          sender: "service",

          type: "text",

          message: aiReply,

          imageUrl: "",

          time: new Date().toISOString()
        });

        /* 广播AI回复 */

        io.emit("receive_message", {

          id: savedAIMessage._id,

          user: savedAIMessage.user,

          sender: savedAIMessage.sender,

          type: savedAIMessage.type,

          message: savedAIMessage.message,

          imageUrl: savedAIMessage.imageUrl,

          username: savedAIMessage.username,

          uid: savedAIMessage.uid,

          serviceId: savedAIMessage.serviceId,

          time: savedAIMessage.time,
          createdAt: savedAIMessage.createdAt

        });

      }, 800);
    }
  });

  socket.on("disconnect", () => {

    console.log("客服系统用户已断开");
  });

});

async function settleExpiredTokenYieldOrders(){

  try{

    const now = new Date();

    const orders = await TokenYieldOrder.find({
      status: "Running",
      endTime: { $lte: now }
    });

    for(const order of orders){

      const user = await User.findById(order.userId);

      if(!user) continue;

      const amount = Number(order.amount || 0);
      const calculated = order.variableYield ? calculateTokenYield(order, order.endTime) : null;
      const profit = calculated ? calculated.profit : Number(order.profit || 0);
      if (calculated) {
        order.profit = profit;
        order.rate = calculated.rate;
      }

      // 修复：正确结算
      user.lockedAsset = Math.max(0, (user.lockedAsset || 0) - amount);
      user.asset = Number(user.asset || 0) + amount + profit;
      user.balance = user.asset;

      user.tokenLocked = Number(user.tokenLocked || 0) - amount;

      user.totalProfit = Number(user.totalProfit || 0) + profit;
      user.tokenProfit = Number(user.tokenProfit || 0) + profit;
      user.tokenTodayProfit = Number(user.tokenTodayProfit || 0) + profit;

      if(!user.records){
        user.records = [];
      }

      user.records.push(
        `Token Yield completed +${profit.toFixed(2)} USDT`
      );

      order.status = "Completed";
      order.completedAt = now;
      await user.save();
      await order.save();
    }

  }catch(err){
    console.log("Settle Token Yield error:", err);
  }
}

async function settleExpiredAIQuantOrders(){

  try{

    const now = new Date();

    const orders = await AIQuantOrder.find({
      status: "Running",
      endTime: { $lte: now }
    });

    for(const order of orders){

      const user = await User.findById(order.userId);

      if(!user) continue;

      const amount = Number(order.amount || 0);
      await prepareAIQuantSettlement(order);
      const profit = Number(order.profit || 0);

      // 修复：正确结算
      user.lockedAsset = Math.max(0, (user.lockedAsset || 0) - amount);
      user.asset = Number(user.asset || 0) + amount + profit;
      user.balance = user.asset;

      user.totalProfit = Number(user.totalProfit || 0) + profit;

      if(!user.records){
        user.records = [];
      }

      user.records.push(
  order.assistantType === "AI Assistant"
? `AI Assistant completed +${profit.toFixed(2)} USDT`
: `AI Quant completed +${profit.toFixed(2)} USDT`

);
      order.status = "Completed";
      order.completedAt = now;

      await user.save();
      await order.save();
    }

  }catch(err){
    console.log("Settle AI Quant error:", err);
  }
}

async function settleExpiredPerpetualContractOrders(){
  try{
    const now = new Date();
    const orders = await PerpetualContractOrder.find({
      status: "Running",
      endTime: { $lte: now }
    });

    for(const order of orders){
      const user = await User.findById(order.userId);
      if(!user) continue;
      await settlePerpetualContractOrder(order, user);
    }
  }catch(err){
    console.log("Settle perpetual contract error:", err);
  }
}

settleExpiredAIQuantOrders();

setInterval(
  settleExpiredAIQuantOrders,
  60000
);

settleExpiredPerpetualContractOrders();

setInterval(
  settleExpiredPerpetualContractOrders,
  15000
);

settleExpiredTokenYieldOrders();

setInterval(
  settleExpiredTokenYieldOrders,
  60000
);


server.listen(PORT, "0.0.0.0", () => {
  console.log(`Server running on http://0.0.0.0:${PORT}`);
});
