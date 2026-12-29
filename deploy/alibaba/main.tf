terraform {
  required_version = ">= 1.5"
  required_providers {
    alicloud = { source = "aliyun/alicloud", version = "~> 1.230" }
  }
}

provider "alicloud" {
  region = var.region
}

# --- Variables ---

variable "region" {
  type    = string
  default = "us-east-1"
}

variable "zone" {
  type    = string
  default = "us-east-1a"
}

variable "instance_type" {
  type    = string
  default = "ecs.t6-c1m1.large"
  description = "ECS instance type. t6 is burstable; use ecs.g7.large for sustained workloads."
}

variable "storage_gb" {
  type    = number
  default = 100
  description = "Size of the data disk in GB"
}

variable "ssh_key_name" {
  type        = string
  description = "Name of an existing ECS key pair for SSH access"
}

variable "domain" {
  type    = string
  default = ""
}

variable "safecloud_version" {
  type    = string
  default = "5.5.0"
}

variable "registrar_url" {
  type    = string
  default = ""
}

variable "registrar_key" {
  type    = string
  default = ""
}

# --- Image ---

data "alicloud_images" "ubuntu" {
  owners     = "system"
  name_regex = "^ubuntu_24"
  most_recent = true
}

# --- Network ---

resource "alicloud_vpc" "jet" {
  vpc_name   = "safecloud-jet-vpc"
  cidr_block = "172.16.0.0/16"
}

resource "alicloud_vswitch" "jet" {
  vpc_id       = alicloud_vpc.jet.id
  cidr_block   = "172.16.1.0/24"
  zone_id      = var.zone
  vswitch_name = "safecloud-jet-vsw"
}

resource "alicloud_security_group" "jet" {
  name        = "safecloud-jet-sg"
  vpc_id      = alicloud_vpc.jet.id
  description = "Safecloud Jet: SSH, HTTP, HTTPS"
}

resource "alicloud_security_group_rule" "ssh" {
  security_group_id = alicloud_security_group.jet.id
  type              = "ingress"
  ip_protocol       = "tcp"
  port_range        = "22/22"
  cidr_ip           = "0.0.0.0/0"
  description       = "SSH"
}

resource "alicloud_security_group_rule" "http" {
  security_group_id = alicloud_security_group.jet.id
  type              = "ingress"
  ip_protocol       = "tcp"
  port_range        = "80/80"
  cidr_ip           = "0.0.0.0/0"
  description       = "HTTP (ACME challenges)"
}

resource "alicloud_security_group_rule" "https" {
  security_group_id = alicloud_security_group.jet.id
  type              = "ingress"
  ip_protocol       = "tcp"
  port_range        = "443/443"
  cidr_ip           = "0.0.0.0/0"
  description       = "HTTPS"
}

# --- ECS instance ---

resource "alicloud_instance" "jet" {
  instance_name        = "safecloud-jet"
  image_id             = data.alicloud_images.ubuntu.images[0].id
  instance_type        = var.instance_type
  security_groups      = [alicloud_security_group.jet.id]
  vswitch_id           = alicloud_vswitch.jet.id
  key_name             = var.ssh_key_name
  internet_max_bandwidth_out = 10
  system_disk_category = "cloud_essd"
  system_disk_size     = 20

  user_data = base64encode(templatefile("${path.module}/user-data.sh.tpl", {
    safecloud_version = var.safecloud_version
    domain            = var.domain
    registrar_url     = var.registrar_url
    registrar_key     = var.registrar_key
  }))
}

# --- Data disk ---

resource "alicloud_disk" "data" {
  availability_zone = var.zone
  category          = "cloud_essd"
  size              = var.storage_gb
  disk_name         = "safecloud-jet-data"
}

resource "alicloud_disk_attachment" "data" {
  instance_id = alicloud_instance.jet.id
  disk_id     = alicloud_disk.data.id
}

# --- Outputs ---

output "public_ip" {
  value = alicloud_instance.jet.public_ip
}

output "ssh" {
  value = "ssh root@${alicloud_instance.jet.public_ip}"
}

output "jet_url" {
  value = var.domain != "" ? "https://${var.domain}" : "http://${alicloud_instance.jet.public_ip}:8080"
}
