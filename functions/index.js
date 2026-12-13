"use strict";

const { initializeApp } = require("firebase-admin/app");

initializeApp();

const {
  approveSubmission,
  rejectSubmission,
  approveClaim,
  rejectClaim,
  approveQuote,
  rejectQuote,
} = require("./src/approvals");
const { msOauthStart, msOauthCallback } = require("./src/oauthMicrosoft");
const { googleOauthStart, googleOauthCallback } = require("./src/oauthGoogle");
const { pullTaskChanges, purgeExpiredLocation } = require("./src/scheduled");
const { reportLocation, getDistanceToVisitor } = require("./src/location");

// Godkendelse/afvisning af besøgendes forslag (kaldes fra opgaveliste-admin.html)
exports.approveSubmission = approveSubmission;
exports.rejectSubmission = rejectSubmission;
exports.approveClaim = approveClaim;
exports.rejectClaim = rejectClaim;

// Godkendelse/afvisning af citater foreslået til legepladsens citatmaskine
exports.approveQuote = approveQuote;
exports.rejectQuote = rejectQuote;

// Étgangs OAuth-forbindelse til Microsoft To Do (primær udbyder)
exports.msOauthStart = msOauthStart;
exports.msOauthCallback = msOauthCallback;

// Étgangs OAuth-forbindelse til Google Tasks (fallback-udbyder)
exports.googleOauthStart = googleOauthStart;
exports.googleOauthCallback = googleOauthCallback;

// Planlagt synkronisering: henter ændringer (fuldført/omdøbt/slettet) fra
// den aktive udbyder tilbage til den offentlige side.
exports.pullTaskChanges = pullTaskChanges;
exports.purgeExpiredLocation = purgeExpiredLocation;

// Live afstand til besøgende: modtager Villads' GPS-position fra OwnTracks
// (reportLocation), og beregner server-side afstanden til en besøgende, der
// har givet samtykke til at dele sin egen placering (getDistanceToVisitor).
exports.reportLocation = reportLocation;
exports.getDistanceToVisitor = getDistanceToVisitor;
