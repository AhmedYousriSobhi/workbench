// The names of the login kinds, read by the Cluster architecture sheet. The old diagram's geometry went with it (ADR 0092).
export const KIND_TEXT = { slurm: 's-login · Slurm', k8s: 'k-login · Kubernetes', both: 'login · Slurm + Kubernetes' },
  KIND_NAME = { slurm: 's-login', k8s: 'k-login', both: 'Slurm + K8s' };
