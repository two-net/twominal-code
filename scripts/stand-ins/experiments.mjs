// Instead of vscode-tas-client, which asks Microsoft whether this user takes
// part in an experiment: nobody does, and nobody is asked.

export const TargetPopulation = { Team: "team", Internal: "internal", Insiders: "insider", Public: "public" };

const service = {
  initializePromise: Promise.resolve(),
  initialFetch: Promise.resolve(),
  isFlightEnabled: () => false,
  isCachedFlightEnabled: async () => false,
  isFlightEnabledAsync: async () => false,
  getTreatmentVariable: () => undefined,
  getTreatmentVariableAsync: async () => undefined,
};
export const getExperimentationService = () => service;
export const getExperimentationServiceAsync = async () => service;
