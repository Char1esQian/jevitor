/** Scenario model, not an ad-rate forecast. USD; excludes business overhead. */
export function estimateAds({
  posts = 10_000, tokens = 1_000, inputPricePerMillion = 0.10,
  paidRequestFraction = 1, requestsPerPaidPost = 1, blockRate = 0.20,
  replacementShare = 1, fillRate = 0.50, billableFraction = 0.50, netCPM = 1,
} = {}) {
  const values = [posts, tokens, inputPricePerMillion, paidRequestFraction, requestsPerPaidPost,
    blockRate, replacementShare, fillRate, billableFraction, netCPM];
  if (values.some(value => !Number.isFinite(value) || value < 0)) throw new Error('Inputs must be finite and nonnegative.');
  if ([paidRequestFraction, blockRate, replacementShare, fillRate, billableFraction].some(value => value > 1)) throw new Error('Fractions must be in [0,1].');
  const modelCost = posts * paidRequestFraction * requestsPerPaidPost * tokens * inputPricePerMillion / 1_000_000;
  const adOpportunities = posts * blockRate * replacementShare;
  const billableImpressions = adOpportunities * fillRate * billableFraction;
  const adRevenue = billableImpressions * netCPM / 1_000;
  return { posts, tokens, modelCost, adOpportunities, billableImpressions, netCPM, adRevenue,
    contributionBeforeOverhead: adRevenue - modelCost,
    breakEvenNetCPM: billableImpressions ? modelCost * 1_000 / billableImpressions : null };
}

if (process.argv[1]?.replaceAll('\\', '/').endsWith('/ad-economics.mjs')) {
  const scenarios = [320, 870, 1_000, 2_000, 5_000].map(tokens => estimateAds({ tokens }));
  console.log(JSON.stringify({
    asOf: '2026-12-01', currency: 'USD',
    priceSource: 'https://blog.google/innovation-and-ai/technology/developers-tools/gemini-decisions-api/',
    assumptions: { monthlyClassifiedPosts: 10_000, paidRequestFraction: 1, requestsPerPaidPost: 1,
      blockRate: 0.20, replacementShare: 1, fillRate: 0.50, billableFraction: 0.50, netCPM: 1 },
    caveats: [
      'Tokens include post input, images, every question instruction and criteria; usage must be measured.',
      'Net CPM, fill, and billability are scenario assumptions, not observed or promised rates.',
      'All classified posts incur inference cost; only blocked posts create ad opportunities.',
      'No server, payment, acquisition, support, app-store or tax costs are included.',
      'Safari extension ad injection is prohibited by Apple; arithmetic does not establish policy feasibility.',
    ], scenarios,
  }, null, 2));
}
