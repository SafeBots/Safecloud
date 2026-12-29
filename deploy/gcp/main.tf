terraform {
  required_version = ">= 1.5"
  required_providers {
    google = { source = "hashicorp/google", version = "~> 6.0" }
  }
}

provider "google" {
  project = var.project
  region  = var.region
  zone    = var.zone
}

# --- Variables ---

variable "project" {
  type        = string
  description = "GCP project ID"
}

variable "region" {
  type    = string
  default = "us-east1"
}

variable "zone" {
  type    = string
  default = "us-east1-b"
}

variable "machine_type" {
  type    = string
  default = "e2-small"
}

variable "storage_gb" {
  type    = number
  default = 100
  description = "Size of the persistent data disk in GB"
}

variable "ssh_public_key" {
  type        = string
  description = "SSH public key content (not path) for the safecloud user"
}

variable "domain" {
  type    = string
  default = ""
  description = "FQDN to point at this Jet. Leave empty for IP-only or managed safecloud.network name."
}

variable "dns_zone" {
  type    = string
  default = ""
  description = "Cloud DNS managed zone name. Required if domain is set."
}

variable "safecloud_version" {
  type    = string
  default = "5.5.0"
}

variable "registrar_url" {
  type    = string
  default = ""
  description = "Registrar URL for managed safecloud.network names."
}

variable "registrar_key" {
  type    = string
  default = ""
  description = "Registrar Ed25519 public key (hex)."
}

# --- Network ---

resource "google_compute_network" "jet" {
  name                    = "safecloud-jet-net"
  auto_create_subnetworks = true
}

resource "google_compute_firewall" "jet" {
  name    = "safecloud-jet-allow"
  network = google_compute_network.jet.name

  allow {
    protocol = "tcp"
    ports    = ["22", "80", "443"]
  }

  source_ranges = ["0.0.0.0/0"]
  target_tags   = ["safecloud-jet"]
}

# --- Data disk ---

resource "google_compute_disk" "data" {
  name = "safecloud-jet-data"
  type = "pd-ssd"
  size = var.storage_gb
  zone = var.zone
}

# --- Instance ---

resource "google_compute_instance" "jet" {
  name         = "safecloud-jet"
  machine_type = var.machine_type
  zone         = var.zone
  tags         = ["safecloud-jet"]

  boot_disk {
    initialize_params {
      image = "ubuntu-os-cloud/ubuntu-2404-lts-amd64"
      size  = 20
      type  = "pd-balanced"
    }
  }

  attached_disk {
    source      = google_compute_disk.data.self_link
    device_name = "safecloud-data"
  }

  network_interface {
    network = google_compute_network.jet.name
    access_config {} # ephemeral public IP
  }

  metadata = {
    ssh-keys = "safecloud:${var.ssh_public_key}"
  }

  metadata_startup_script = templatefile("${path.module}/startup.sh.tpl", {
    safecloud_version = var.safecloud_version
    domain            = var.domain
    registrar_url     = var.registrar_url
    registrar_key     = var.registrar_key
  })
}

# --- Optional Cloud DNS record ---

resource "google_dns_record_set" "jet" {
  count        = var.domain != "" && var.dns_zone != "" ? 1 : 0
  managed_zone = var.dns_zone
  name         = "${var.domain}."
  type         = "A"
  ttl          = 60
  rrdatas      = [google_compute_instance.jet.network_interface[0].access_config[0].nat_ip]
}

# --- Outputs ---

output "public_ip" {
  value = google_compute_instance.jet.network_interface[0].access_config[0].nat_ip
}

output "ssh" {
  value = "ssh safecloud@${google_compute_instance.jet.network_interface[0].access_config[0].nat_ip}"
}

output "jet_url" {
  value = var.domain != "" ? "https://${var.domain}" : "http://${google_compute_instance.jet.network_interface[0].access_config[0].nat_ip}:8080"
}
